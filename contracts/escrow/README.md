# TrustBridge milestone escrow (Soroban)

A Soroban smart contract that holds donations in escrow and releases them to a campaign owner one milestone at a time, only after a designated reviewer approves each milestone. Whatever is never approved before the review deadline can be reclaimed by the donors who gave it.

It is part of [TrustBridge](../../README.md), a humanitarian aid donation platform on Stellar.

## Why

Donors cannot easily tell whether aid money reaches its purpose. With this contract the rules are on-chain and anyone can verify them:

- Funds sit in the contract, not in the owner's wallet.
- A milestone's share can only be released after the approver signs it off, and it can only be paid to the campaign owner.
- If a milestone is never approved, each donor can take back their proportional share after the review deadline.

## How a campaign works

1. **Create.** The owner opens a campaign with a goal, two deadlines and milestone shares in basis points that must add up to 10,000 (for example `[5000, 5000]`).
2. **Donate** until the funding deadline. Funds move from the donor into the contract.
3. **Approve.** Until the review deadline, the approver signs off milestones one by one.
4. **Release.** Anyone can trigger the payout of an approved milestone; it goes to the owner.
5. **Refund.** After the review deadline, each donor can reclaim their share of the unapproved portion.

## Interface

| Function | Who signs | Does |
| --- | --- | --- |
| `__constructor(token)` | deployer | Sets the token the escrow holds (native XLM contract on testnet) |
| `create_campaign(campaign_id, owner, approver, goal, funding_deadline, review_deadline, milestones)` | owner | Opens a campaign |
| `donate(campaign_id, donor, amount)` | donor | Moves funds into escrow |
| `approve_milestone(campaign_id, index)` | approver | Approves one milestone before the review deadline |
| `release(campaign_id, index)` | anyone | Pays an approved milestone to the owner |
| `refund(campaign_id, donor)` | donor | After review, returns the donor's share of the unapproved portion |
| `get_campaign`, `get_donation`, `refundable` | none | Read-only views |

Amounts are in the token's base units (stroops for XLM: 1 XLM = 10,000,000).

## Guarantees and limits (read this)

- Rounding always favours the contract, so it can never pay out more than it holds. A few stroops of dust can remain.
- **Trust model:** the approver is trusted to judge milestones honestly. The contract guarantees *what happens after a decision*, not that the decision is right. Using a multisig or a DAO as approver is a natural extension.
- One token per deployment, chosen at deploy time. Campaign data is stored for about 30 days at a time and is refreshed on every interaction.
- The contract is not upgradeable and has not been independently audited. It is a hackathon-stage project: use test funds only.

## Test it

The unit tests run without any network. On a machine with Rust:

```bash
cd contracts/escrow
cargo test
```

Or let GitHub run them: the `CI` workflow runs `cargo test` on every push.

## Deploy and demo on the Stellar test network

The **Escrow testnet demo** workflow (Actions tab, run manually) builds the contract, deploys it with throwaway funded keys, and plays the whole story: create, donate, approve, release, wait for the review window, refund. The job summary shows the contract id; every transaction is listed on the explorer page for that contract.

To run it yourself with the [Stellar CLI](https://developers.stellar.org/docs/tools/cli):

```bash
rustup target add wasm32v1-none
stellar contract build
./scripts/testnet-demo.sh
```
