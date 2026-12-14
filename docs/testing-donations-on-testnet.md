# Testing donations on the Stellar test network

This walkthrough proves a real donation end to end without spending real money. It takes about 15 minutes and needs two browser-wallet accounts: one that **receives** (the campaign creator) and one that **donates**.

## 1. Prepare two test accounts

1. Install [Freighter](https://www.freighter.app) (or Lobstr).
2. In the extension, switch the network to **Test Network** (Freighter: network selector, choose *Test Net*).
3. Create two accounts and copy their public keys (they start with `G`). Call them **Creator** and **Donor**.
4. Fund both with free test XLM by opening this address in a browser (replace the key):
   `https://friendbot.stellar.org/?addr=YOUR_PUBLIC_KEY`

   The campaign wallet must exist on the network before it can receive a payment, so fund the Creator account too.

## 2. Run TrustBridge against testnet

```bash
# backend/.env
STELLAR_NETWORK=testnet
JWT_SECRET=any-long-random-string-for-local-use-only

cd backend && npm install && npm run dev      # http://localhost:5000
# in a second terminal, from the repository root
npm install && npm run dev                    # http://localhost:5173
```

Open `http://localhost:5000/api/config`. It must show `"network":"testnet"`. The donate dialog also shows a blue "Test network" notice. If you see a red "Mainnet" notice, stop: the API is configured for real funds.

## 3. Create a campaign that pays the Creator

1. In the app, sign up as **Creator** and connect the Creator wallet (**Connect wallet**, then Freighter). Connecting saves the wallet address to your profile.
2. Create a campaign. Its donation wallet defaults to the Creator's linked wallet.

## 4. Donate as the Donor

1. Sign out, sign up as **Donor**, and connect the Donor wallet in Freighter (switch the active account in the extension first).
2. Open **Campaigns**, click **Donate** on the Creator's campaign, choose an amount, and click **Sign and donate**.
3. Approve the payment in the Freighter popup.

## 5. What you should see

- The dialog shows **Thank you!** with a **View transaction** link to a block explorer.
- The campaign's raised amount and donor count increase after the dialog closes.
- **Transactions** lists the donation, and the CSV export includes its hash.
- On the explorer page, the payment goes from the Donor to the Creator for the exact amount.

Save the transaction hash. It is the evidence that the flow works.

## Troubleshooting

| Message or symptom | Cause and fix |
| --- | --- |
| "Your wallet account does not exist on the testnet network yet" | Fund the Donor with Friendbot |
| "The campaign wallet does not exist on this network yet" | Fund the Creator with Friendbot |
| "The signature was not accepted. Check that your wallet is on the same network" | Switch the wallet to Test Network (Lobstr signs for the network selected in its extension) |
| "Transaction was not signed by your connected wallet" | The wallet in the extension differs from the one connected in the app. Reconnect it |
| "This campaign has no donation wallet yet" | The creator had no linked wallet when creating it. Create a new campaign after connecting a wallet |
| Button says "Signing is supported with Freighter and Lobstr" | Manual address entry, xBull and Albedo cannot sign yet ([#34](https://github.com/trustbridge-platform/trustbridge/issues/34), [#35](https://github.com/trustbridge-platform/trustbridge/issues/35)) |

## Going to mainnet

Donations move real XLM on mainnet. Only set `STELLAR_NETWORK=mainnet` on a deployment you have tested on testnet first, and tell users clearly what they are signing.
