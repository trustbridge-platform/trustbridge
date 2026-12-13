import test from "node:test";
import assert from "node:assert/strict";

// The service reads STELLAR_NETWORK when it loads, so set it before importing.
process.env.STELLAR_NETWORK = "testnet";
const { getPublicConfig, describeSubmitError } = await import("../src/services/stellar.js");

test("reports the configured network and its endpoints", () => {
  const config = getPublicConfig();
  assert.equal(config.network, "testnet");
  assert.equal(config.networkPassphrase, "Test SDF Network ; September 2015");
  assert.match(config.horizonUrl, /horizon-testnet/);
  assert.match(config.explorerTxBaseUrl, /\/testnet\/tx\/$/);
});

test("maps known Horizon result codes to readable messages", () => {
  assert.match(describeSubmitError({ transaction: "tx_failed", operations: ["op_underfunded"] }), /enough XLM/);
  assert.match(describeSubmitError({ operations: ["op_no_destination"] }), /campaign wallet/);
  assert.match(describeSubmitError({ transaction: "tx_bad_auth" }), /same network/);
});

test("falls back to a generic message for unknown or missing codes", () => {
  assert.equal(describeSubmitError({ transaction: "tx_something_new" }), "The Stellar network rejected the transaction");
  assert.equal(describeSubmitError(undefined), "The Stellar network rejected the transaction");
});
