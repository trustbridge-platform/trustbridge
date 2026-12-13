import { Horizon, Networks, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";

const NETWORKS = {
  mainnet: { passphrase: Networks.PUBLIC, horizonUrl: "https://horizon.stellar.org" },
  testnet: { passphrase: Networks.TESTNET, horizonUrl: "https://horizon-testnet.stellar.org" },
};

/**
 * Network selection comes from STELLAR_NETWORK ("testnet" | "mainnet").
 * Defaults to mainnet so existing deployments keep their behaviour; use
 * testnet for local development (see backend/.env.example).
 */
function resolveNetworkName() {
  const requested = (process.env.STELLAR_NETWORK || "mainnet").toLowerCase();
  if (requested === "mainnet" || requested === "testnet") return requested;
  console.warn(`[stellar] Unknown STELLAR_NETWORK "${process.env.STELLAR_NETWORK}", falling back to mainnet`);
  return "mainnet";
}

export const NETWORK_NAME = resolveNetworkName();
export const NETWORK_PASSPHRASE = NETWORKS[NETWORK_NAME].passphrase;
export const HORIZON_URL = NETWORKS[NETWORK_NAME].horizonUrl;

const server = new Horizon.Server(HORIZON_URL);

const EXPLORERS = {
  mainnet: "https://stellar.expert/explorer/public/tx/",
  testnet: "https://stellar.expert/explorer/testnet/tx/",
};

/**
 * Network details the frontend needs to build, sign and display transactions.
 * Served publicly at GET /api/config so the browser never has to guess which
 * network the API is on.
 */
export function getPublicConfig() {
  return {
    network: NETWORK_NAME,
    networkPassphrase: NETWORK_PASSPHRASE,
    horizonUrl: HORIZON_URL,
    explorerTxBaseUrl: EXPLORERS[NETWORK_NAME],
  };
}

export function isValidPublicKey(address) {
  return typeof address === "string" && StrKey.isValidEd25519PublicKey(address);
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export async function getAccountBalance(address) {
  try {
    const account = await server.loadAccount(address);
    const xlm = account.balances.find((b) => b.asset_type === "native");
    return parseFloat(xlm.balance);
  } catch {
    return 0;
  }
}

/**
 * Decode a signed transaction envelope and return the one thing we support:
 * a single native XLM payment. The amount and destination come from the
 * signed transaction itself, never from fields the client sends alongside it,
 * so a caller cannot claim a different amount than the one actually paid.
 */
export function parsePaymentTransaction(xdr) {
  if (typeof xdr !== "string" || xdr.length === 0) throw httpError(400, "Signed transaction required");

  let tx;
  try {
    tx = TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  } catch {
    throw httpError(400, "Invalid transaction");
  }

  // Fee-bump envelopes have no `operations` of their own
  if (!Array.isArray(tx.operations) || tx.operations.length !== 1) {
    throw httpError(400, "Transaction must contain exactly one payment operation");
  }

  const [op] = tx.operations;
  if (op.type !== "payment" || !op.asset.isNative()) {
    throw httpError(400, "Only native XLM payments are supported");
  }

  const amount = Number(op.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw httpError(400, "Invalid payment amount");

  return {
    source: tx.source,
    destination: op.destination,
    amount,
    memo: tx.memo?.value ? String(tx.memo.value) : null,
  };
}

const SUBMIT_ERRORS = {
  tx_bad_seq: "Your account changed while you were signing. Please try again.",
  tx_too_late: "The transaction expired before it was submitted. Please try again.",
  tx_bad_auth: "The signature was not accepted. Check that your wallet is on the same network as TrustBridge.",
  tx_insufficient_balance: "Your wallet does not have enough XLM to cover this payment and its reserve.",
  tx_insufficient_fee: "The network fee was too low. Please try again.",
  tx_no_source_account: "Your wallet account does not exist on this network yet. Fund it first.",
  op_underfunded: "Your wallet does not have enough XLM for this donation.",
  op_no_destination: "The campaign wallet does not exist on this network yet.",
  op_low_reserve: "The payment would leave an account below the network's minimum balance.",
  op_line_full: "The campaign wallet cannot receive this payment.",
};

/** Turn Horizon result codes into a message a donor can act on. */
export function describeSubmitError(codes) {
  const all = [codes?.transaction, ...(codes?.operations ?? [])].filter(Boolean);
  for (const code of all) {
    if (SUBMIT_ERRORS[code]) return SUBMIT_ERRORS[code];
  }
  return "The Stellar network rejected the transaction";
}

/** Submit an already-signed transaction (XDR, base64) to Horizon and return its hash. */
export async function submitSignedTransaction(xdr) {
  try {
    const tx = TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
    const result = await server.submitTransaction(tx);
    return result.hash;
  } catch (err) {
    const codes = err?.response?.data?.extras?.result_codes;
    console.error("[stellar] submit failed:", codes || err.message);
    throw httpError(502, describeSubmitError(codes));
  }
}

export { server as stellarServer };
