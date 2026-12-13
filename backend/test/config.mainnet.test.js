import test from "node:test";
import assert from "node:assert/strict";

process.env.STELLAR_NETWORK = "mainnet";
const { getPublicConfig } = await import("../src/services/stellar.js");

test("mainnet config points at the public network", () => {
  const config = getPublicConfig();
  assert.equal(config.network, "mainnet");
  assert.equal(config.networkPassphrase, "Public Global Stellar Network ; September 2015");
  assert.equal(config.horizonUrl, "https://horizon.stellar.org");
  assert.match(config.explorerTxBaseUrl, /\/public\/tx\/$/);
});
