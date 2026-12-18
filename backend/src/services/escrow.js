import * as StellarSdk from "@stellar/stellar-sdk";
import { NETWORK_NAME, NETWORK_PASSPHRASE } from "./stellar.js";

// Talks to the TrustBridge escrow contract (contracts/escrow) over Soroban RPC.
//
// Pattern for anything a user must authorise (create, donate, refund):
//   1. the server builds and simulates the transaction (prepareInvocation),
//   2. the user's wallet signs it in the browser,
//   3. the server re-reads what was signed (describeEscrowCall), checks it,
//      then submits it (submitSigned).
// Reviewer actions (approve, release) are signed by the server's approver key.

const DEFAULT_RPC = { testnet: "https://soroban-testnet.stellar.org" };
const STROOPS_PER_XLM = 10_000_000n;
const USER_CALLS = ["create_campaign", "donate", "refund"];
// Account used only to simulate read-only calls (the SDK's own convention).
const NULL_ACCOUNT = StellarSdk.StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** Read the escrow settings from the environment at call time. */
export function getEscrowConfig() {
  const contractId = process.env.ESCROW_CONTRACT_ID || "";
  const rpcUrl = process.env.SOROBAN_RPC_URL || DEFAULT_RPC[NETWORK_NAME] || "";
  let approver = null;
  if (process.env.ESCROW_APPROVER_SECRET) {
    try {
      approver = StellarSdk.Keypair.fromSecret(process.env.ESCROW_APPROVER_SECRET);
    } catch {
      approver = null;
    }
  }
  return { enabled: Boolean(contractId && rpcUrl), contractId, rpcUrl, approver };
}

function requireEnabled() {
  const config = getEscrowConfig();
  if (!config.enabled) throw httpError(503, "On-chain escrow is not configured on this server");
  return config;
}

function requireApprover(config) {
  if (!config.approver) throw httpError(503, "The reviewer key is not configured on this server");
  return config.approver;
}

// ---------- pure helpers (unit tested) ----------

/** "10.5" XLM -> 105000000n stroops. */
export function xlmToStroops(input) {
  const text = String(input).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(text)) {
    throw httpError(400, "Enter an amount with at most 7 decimal places");
  }
  const [whole, fraction = ""] = text.split(".");
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, "0"));
  if (stroops <= 0n) throw httpError(400, "The amount must be greater than zero");
  return stroops;
}

/** 105000000n stroops -> "10.5". */
export function stroopsToXlm(stroops) {
  const value = BigInt(stroops);
  const whole = value / STROOPS_PER_XLM;
  const fraction = (value % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

// Mirrors the Error enum in contracts/escrow/src/lib.rs.
const CONTRACT_ERRORS = {
  1: "The escrow contract is not initialised.",
  2: "A campaign with this id already exists on-chain.",
  3: "This campaign does not exist on-chain yet.",
  4: "That amount is not valid.",
  5: "The deadlines are not valid: funding must end in the future and review must end after funding.",
  6: "Milestone shares must be between 1 and 10 and add up to exactly 100%.",
  7: "Donations to this campaign have closed.",
  8: "The review period for this campaign has ended.",
  9: "Refunds open only after the review period ends.",
  10: "That milestone does not exist.",
  11: "That milestone is already approved.",
  12: "That milestone has not been approved yet.",
  13: "That milestone has already been released.",
  14: "You have already claimed your refund.",
  15: "There is nothing left to refund.",
};

/** Turn a Soroban error message such as "Error(Contract, #7)" into plain English. */
export function describeContractError(message) {
  const match = /Error\(Contract, #(\d+)\)/.exec(String(message ?? ""));
  return match ? CONTRACT_ERRORS[Number(match[1])] ?? null : null;
}

/** JSON cannot carry bigint, so write those as strings. */
export function toJson(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJson(item)]));
  }
  return value;
}

/**
 * Decode a signed transaction and report which contract function it calls and
 * with what arguments, so the server checks what was really signed rather than
 * trusting the request body.
 */
export function describeEscrowCall(xdr) {
  let tx;
  try {
    tx = StellarSdk.TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  } catch {
    throw httpError(400, "Invalid transaction");
  }
  if (!Array.isArray(tx.operations) || tx.operations.length !== 1) {
    throw httpError(400, "The transaction must contain exactly one operation");
  }
  const [op] = tx.operations;
  if (op.type !== "invokeHostFunction" || op.func.switch().name !== "hostFunctionTypeInvokeContract") {
    throw httpError(400, "Only contract calls are accepted");
  }
  const invocation = op.func.invokeContract();
  return {
    source: tx.source,
    contractId: StellarSdk.Address.fromScAddress(invocation.contractAddress()).toString(),
    method: String(invocation.functionName()),
    args: invocation.args().map((arg) => StellarSdk.scValToNative(arg)),
    tx,
  };
}

// ---------- argument builders ----------

const u32 = (n) => StellarSdk.xdr.ScVal.scvU32(Number(n));
const u64 = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: "u64" });
const i128 = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: "i128" });
const address = (a) => new StellarSdk.Address(a).toScVal();
const u32List = (list) => StellarSdk.xdr.ScVal.scvVec(list.map((n) => StellarSdk.xdr.ScVal.scvU32(Number(n))));

// ---------- RPC plumbing ----------

function rpcServer(config) {
  return new StellarSdk.rpc.Server(config.rpcUrl);
}

/** Build and simulate a contract call so it carries its resource footprint. */
async function prepareInvocation(config, source, method, args) {
  const server = rpcServer(config);
  let account;
  try {
    account = await server.getAccount(source);
  } catch {
    throw httpError(400, `The wallet ${source.slice(0, 6)}... does not exist on the ${NETWORK_NAME} network yet. Fund it first.`);
  }
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(config.contractId).call(method, ...args))
    .setTimeout(180)
    .build();
  try {
    return await server.prepareTransaction(tx);
  } catch (err) {
    throw httpError(400, describeContractError(err?.message) || "The network could not prepare this transaction");
  }
}

async function submitAndWait(config, tx) {
  const server = rpcServer(config);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw httpError(502, "The network did not accept the transaction. Please try again.");
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS") return { hash: sent.hash };
    if (result.status === "FAILED") throw httpError(409, "The transaction failed on-chain.");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw httpError(504, `Timed out waiting for the network. Check the explorer for transaction ${sent.hash}.`);
}

// ---------- operations ----------

export async function readCampaign(campaignId) {
  const config = requireEnabled();
  const server = rpcServer(config);
  const tx = new StellarSdk.TransactionBuilder(new StellarSdk.Account(NULL_ACCOUNT, "0"), {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(config.contractId).call("get_campaign", u32(campaignId)))
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (StellarSdk.rpc.Api.isSimulationError(simulation)) {
    throw httpError(404, describeContractError(simulation.error) || "Campaign not found on-chain");
  }
  return toJson(StellarSdk.scValToNative(simulation.result.retval));
}

export async function prepareCreate({ campaignId, owner, goalStroops, fundingDeadline, reviewDeadline, milestones }) {
  const config = requireEnabled();
  const approver = requireApprover(config);
  const prepared = await prepareInvocation(config, owner, "create_campaign", [
    u32(campaignId),
    address(owner),
    address(approver.publicKey()),
    i128(goalStroops),
    u64(fundingDeadline),
    u64(reviewDeadline),
    u32List(milestones),
  ]);
  return prepared.toXDR();
}

export async function prepareDonation({ campaignId, donor, stroops }) {
  const config = requireEnabled();
  const prepared = await prepareInvocation(config, donor, "donate", [u32(campaignId), address(donor), i128(stroops)]);
  return prepared.toXDR();
}

export async function prepareRefund({ campaignId, donor }) {
  const config = requireEnabled();
  const prepared = await prepareInvocation(config, donor, "refund", [u32(campaignId), address(donor)]);
  return prepared.toXDR();
}

/** Submit a user-signed escrow transaction after checking what it does. */
export async function submitSigned(xdr, { campaignId, signer }) {
  const config = requireEnabled();
  const call = describeEscrowCall(xdr);

  if (call.contractId !== config.contractId) throw httpError(400, "This transaction is not for the TrustBridge escrow contract");
  if (!USER_CALLS.includes(call.method)) throw httpError(400, "That contract function cannot be submitted here");
  if (call.args[0] !== Number(campaignId)) throw httpError(400, "The transaction is for a different campaign");
  if (call.source !== signer) throw httpError(400, "The transaction was not signed by your connected wallet");
  // The second argument is the donor (donate, refund) or the owner (create).
  if (call.args[1] !== call.source) throw httpError(400, "The transaction acts for a different account");

  const { hash } = await submitAndWait(config, call.tx);
  return { hash, method: call.method, args: call.args, contractId: config.contractId, source: call.source };
}

/** Reviewer approval, signed by the server's approver key. */
export async function approveMilestone({ campaignId, index }) {
  const config = requireEnabled();
  const approver = requireApprover(config);
  const prepared = await prepareInvocation(config, approver.publicKey(), "approve_milestone", [u32(campaignId), u32(index)]);
  prepared.sign(approver);
  return submitAndWait(config, prepared);
}

/** Anyone may trigger a release; the server relays it. Money only goes to the owner. */
export async function releaseMilestone({ campaignId, index }) {
  const config = requireEnabled();
  const approver = requireApprover(config);
  const prepared = await prepareInvocation(config, approver.publicKey(), "release", [u32(campaignId), u32(index)]);
  prepared.sign(approver);
  return submitAndWait(config, prepared);
}
