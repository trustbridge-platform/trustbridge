import { Router } from "express";
import { authMiddleware } from "../middleware/auth.js";
import { adminOnly } from "../middleware/admin.js";
import { findCampaignById, recordDonation } from "../models/Campaign.js";
import { createTransaction } from "../models/Transaction.js";
import { NETWORK_NAME } from "../services/stellar.js";
import {
  approveMilestone,
  getEscrowConfig,
  prepareCreate,
  prepareDonation,
  prepareRefund,
  readCampaign,
  releaseMilestone,
  stroopsToXlm,
  submitSigned,
  xlmToStroops,
} from "../services/escrow.js";

const router = Router();

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Wrap a handler so thrown errors become JSON responses with the right status. */
const route = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error("Escrow route error:", err);
    res.status(status).json({ error: status === 500 ? "Escrow request failed" : err.message });
  }
};

function positiveInt(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw httpError(400, `Invalid ${label}`);
  return number;
}

function campaignIdFrom(req) {
  const id = positiveInt(req.params.id, "campaign id");
  if (id === 0) throw httpError(400, "Invalid campaign id");
  return id;
}

function requireWallet(req) {
  if (!req.user.walletAddress) throw httpError(400, "Connect a wallet before using escrow");
  return req.user.walletAddress;
}

// Public: whether escrow is configured and where it lives. Never includes secrets.
router.get(
  "/config",
  route(async (req, res) => {
    const config = getEscrowConfig();
    res.json({
      enabled: config.enabled,
      contractId: config.contractId || null,
      network: NETWORK_NAME,
      approver: config.approver ? config.approver.publicKey() : null,
    });
  })
);

// Public: the campaign's on-chain state (raised, milestones, approvals, deadlines).
router.get(
  "/campaigns/:id",
  route(async (req, res) => {
    res.json({ campaign: await readCampaign(campaignIdFrom(req)) });
  })
);

// The campaign's creator opens it on-chain. Returns an unsigned transaction.
router.post(
  "/campaigns/:id/prepare-create",
  authMiddleware,
  route(async (req, res) => {
    const id = campaignIdFrom(req);
    const owner = requireWallet(req);

    const campaign = findCampaignById(id);
    if (!campaign) throw httpError(404, "Campaign not found");
    if (campaign.creator_id !== req.user.id && req.user.role !== "admin") {
      throw httpError(403, "Only the campaign creator can open it on-chain");
    }

    const milestones = req.body.milestones;
    if (!Array.isArray(milestones) || milestones.length < 1 || milestones.length > 10) {
      throw httpError(400, "Provide between 1 and 10 milestones");
    }
    const shares = milestones.map((value) => positiveInt(value, "milestone share"));
    if (shares.some((share) => share === 0) || shares.reduce((a, b) => a + b, 0) !== 10_000) {
      throw httpError(400, "Milestone shares are in basis points and must add up to exactly 10000");
    }

    const reviewDays = req.body.reviewDays === undefined ? 14 : positiveInt(req.body.reviewDays, "review days");
    if (reviewDays < 1 || reviewDays > 365) throw httpError(400, "Review period must be 1 to 365 days");

    const fundingDeadline = Math.floor(new Date(campaign.end_date).getTime() / 1000);
    if (!Number.isFinite(fundingDeadline) || fundingDeadline <= Math.floor(Date.now() / 1000)) {
      throw httpError(400, "The campaign's end date must be in the future");
    }

    const xdr = await prepareCreate({
      campaignId: id,
      owner,
      goalStroops: BigInt(Math.round(Number(campaign.goal) * 10_000_000)),
      fundingDeadline,
      reviewDeadline: fundingDeadline + reviewDays * 86_400,
      milestones: shares,
    });
    res.json({ xdr });
  })
);

router.post(
  "/campaigns/:id/prepare-donate",
  authMiddleware,
  route(async (req, res) => {
    const id = campaignIdFrom(req);
    const donor = requireWallet(req);
    const xdr = await prepareDonation({ campaignId: id, donor, stroops: xlmToStroops(req.body.amount) });
    res.json({ xdr });
  })
);

router.post(
  "/campaigns/:id/prepare-refund",
  authMiddleware,
  route(async (req, res) => {
    const xdr = await prepareRefund({ campaignId: campaignIdFrom(req), donor: requireWallet(req) });
    res.json({ xdr });
  })
);

// Submit a transaction the user's wallet has signed (create, donate or refund).
router.post(
  "/campaigns/:id/submit",
  authMiddleware,
  route(async (req, res) => {
    const id = campaignIdFrom(req);
    const signer = requireWallet(req);
    if (typeof req.body.xdr !== "string" || !req.body.xdr) throw httpError(400, "Signed transaction required");

    const result = await submitSigned(req.body.xdr, { campaignId: id, signer });

    // The chain is the source of truth. Mirror donations into the local database
    // so the campaign list and transaction history stay current; a failure here
    // must not hide a transaction that already succeeded.
    if (result.method === "donate" && findCampaignById(id)) {
      try {
        const amount = Number(stroopsToXlm(result.args[2]));
        createTransaction({
          hash: result.hash,
          from: result.source,
          to: result.contractId,
          amount,
          type: "donation",
          status: "confirmed",
          memo: `escrow:${id}`,
          campaign_id: id,
          user_id: req.user.id,
        });
        recordDonation(id, amount);
      } catch (err) {
        console.error("Could not mirror the escrow donation locally:", err.message);
      }
    }

    res.json({ hash: result.hash, method: result.method });
  })
);

// Reviewer action: only administrators can trigger the server's approver key.
router.post(
  "/campaigns/:id/milestones/:index/approve",
  authMiddleware,
  adminOnly,
  route(async (req, res) => {
    const { hash } = await approveMilestone({
      campaignId: campaignIdFrom(req),
      index: positiveInt(req.params.index, "milestone index"),
    });
    res.json({ hash });
  })
);

// Anyone signed in can relay a release of an already approved milestone.
router.post(
  "/campaigns/:id/milestones/:index/release",
  authMiddleware,
  route(async (req, res) => {
    const { hash } = await releaseMilestone({
      campaignId: campaignIdFrom(req),
      index: positiveInt(req.params.index, "milestone index"),
    });
    res.json({ hash });
  })
);

export default router;
