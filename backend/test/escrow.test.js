import test from "node:test";
import assert from "node:assert/strict";
import * as StellarSdk from "@stellar/stellar-sdk";

// The service reads STELLAR_NETWORK when it loads, so set it before importing.
process.env.STELLAR_NETWORK = "testnet";
const { xlmToStroops, stroopsToXlm, describeContractError, describeEscrowCall, toJson } = await import(
  "../src/services/escrow.js"
);

const { Account, Address, Contract, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr, Operation, Asset } =
  StellarSdk;

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));

function contractCallXdr(method, args, source = Keypair.random().publicKey()) {
  const tx = new TransactionBuilder(new Account(source, "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(CONTRACT_ID).call(method, ...args))
    .setTimeout(30)
    .build();
  return { xdr: tx.toXDR(), source };
}

test("converts XLM to stroops exactly", () => {
  assert.equal(xlmToStroops("1"), 10_000_000n);
  assert.equal(xlmToStroops("10.5"), 105_000_000n);
  assert.equal(xlmToStroops("0.0000001"), 1n);
  assert.equal(xlmToStroops(25), 250_000_000n);
});

test("rejects amounts that are zero, negative, malformed or too precise", () => {
  for (const bad of ["0", "-1", "abc", "1.12345678", "1e3", "", "1,5"]) {
    assert.throws(() => xlmToStroops(bad), { status: 400 }, `${bad} should be rejected`);
  }
});

test("converts stroops back to a clean XLM string", () => {
  assert.equal(stroopsToXlm(105_000_000n), "10.5");
  assert.equal(stroopsToXlm(10_000_000n), "1");
  assert.equal(stroopsToXlm(1n), "0.0000001");
});

test("explains contract errors in plain English", () => {
  assert.match(describeContractError("HostError: Error(Contract, #7)"), /closed/);
  assert.match(describeContractError("Error(Contract, #14)"), /already claimed/);
  assert.equal(describeContractError("Error(Contract, #999)"), null);
  assert.equal(describeContractError("something else"), null);
});

test("writes bigint values as strings so they survive JSON", () => {
  assert.deepEqual(toJson({ raised: 5n, list: [1n, 2], nested: { x: 3n } }), {
    raised: "5",
    list: ["1", 2],
    nested: { x: "3" },
  });
});

test("reads the contract, function, signer and arguments from a signed donation", () => {
  const donor = Keypair.random().publicKey();
  const { xdr: donation } = contractCallXdr(
    "donate",
    [xdr.ScVal.scvU32(7), new Address(donor).toScVal(), nativeToScVal(5_000_000n, { type: "i128" })],
    donor
  );
  const call = describeEscrowCall(donation);
  assert.equal(call.contractId, CONTRACT_ID);
  assert.equal(call.method, "donate");
  assert.equal(call.source, donor);
  assert.deepEqual(call.args, [7, donor, 5_000_000n]);
});

test("rejects transactions that are not a single contract call", () => {
  assert.throws(() => describeEscrowCall("not-xdr"), { status: 400 });

  const source = Keypair.random();
  const payment = new TransactionBuilder(new Account(source.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: "1" }))
    .setTimeout(30)
    .build();
  assert.throws(() => describeEscrowCall(payment.toXDR()), { status: 400 });
});
