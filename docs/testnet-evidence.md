# Escrow contract: testnet evidence

Contract (Stellar testnet): `CDGFDL4L5FZOZ6JR6NP25IYZSECDDSAG6E5EYRSIQVJG34PIBDARMH24`

Produced by the GitHub Actions workflow `Escrow testnet demo` (run 50194572706, 18 Dec 2026), which deploys the contract from `contracts/escrow/` and plays one full campaign. Each step below was decoded from the transaction itself on Horizon.

| # | Step | Transaction (Horizon) |
|---|------|-----------------------|
| 1 | Upload contract WASM | [fef79e72...](https://horizon-testnet.stellar.org/transactions/fef79e72399c589ecfc1391e57545cf2d30c01f367fb4bf0cf286df432e7bc66) |
| 2 | Deploy contract | [9116cde9...](https://horizon-testnet.stellar.org/transactions/9116cde9f2d765cc8494b1fb29a3902d915d9970cc2ad3cd2387c95852f08a0a) |
| 3 | `create_campaign` (milestones 50% / 50%) | [6eab4065...](https://horizon-testnet.stellar.org/transactions/6eab4065ce0c263eb061410cc3953309aa291724fdbe5404ad8c41922253ebfd) |
| 4 | `donate` (50 XLM) | [1deb1c7e...](https://horizon-testnet.stellar.org/transactions/1deb1c7e6d2779ffdec488674b30fe62372add51adb0bee192acfa96acb49aaf) |
| 5 | `approve_milestone` (milestone 0) | [0f630675...](https://horizon-testnet.stellar.org/transactions/0f630675cabd73f1a34af94e8318866c656461270adf489bc8314f75b211b7cd) |
| 6 | `release` (milestone 0 paid to the owner) | [9d8d5a98...](https://horizon-testnet.stellar.org/transactions/9d8d5a9892482797ce49d4681cc9c15b7d231595bc41b33036ac22d9d675b20b) |
| 7 | `refund` (unapproved half returned to the donor) | [cd472119...](https://horizon-testnet.stellar.org/transactions/cd472119c514888c29a7dd3e0ec4dc4ef9f66f94bd608bdff0b0beeeb22d7995) |

## What the run shows

- Campaign state after the release: raised 500,000,000 stroops (50 XLM), goal 1,000,000,000, `approved: [true,false]`, `released: [true,false]`.
- `refundable` for the donor before the refund: 250,000,000 stroops (25 XLM), the unapproved half.
- Donor balance went from 99,338,786,254 to 99,588,418,941 stroops, a gain of 249,632,687 stroops (25 XLM minus network fees).
- All seven transactions are `successful=true` on Horizon. The refund is also `SUCCESS` on the Soroban RPC (ledger 6306384).

## Verify it yourself

Open any Horizon link above, or query the Soroban RPC `getTransaction` method with a hash. Testnet RPC nodes only keep recent history, so Horizon is the more durable source.

## Note on Stellar Expert

When checked on 18 Dec 2026, Stellar Expert's testnet pages reported "not found" for this contract and its transactions, although Horizon and the RPC confirmed them. We believe this is an indexing problem on the explorer's side. If the pages load later, they will show the same transactions.

## Limits

- This demo uses throwaway CI accounts on testnet, with the native XLM contract as the token.
- The escrow has not been audited, and the approver is a trusted role.
