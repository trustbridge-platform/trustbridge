import type { NetworkConfig } from "./stellarNetwork";

/**
 * Validate a user-entered XLM amount and return it in the form Stellar expects:
 * a positive decimal with at most 7 digits after the point and no trailing zeros.
 */
export function normalizeAmount(input: string | number): string {
  const text = String(input).trim();
  if (!/^\d+(\.\d{1,7})?$/.test(text)) {
    throw new Error("Enter an amount with at most 7 decimal places.");
  }
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("The amount must be greater than zero.");
  }
  if (value > 1_000_000_000) {
    throw new Error("That amount is too large.");
  }
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

type DonationXdrOptions = {
  source: string;
  destination: string;
  amount: string; // already normalised
  memo?: string;
  config: NetworkConfig;
};

/**
 * Build an unsigned transaction (base64 XDR) with a single native XLM payment.
 * The sequence number comes from Horizon, so the account must exist on the
 * network. The server re-reads the destination and amount from the signed XDR
 * and rejects anything that does not match the campaign.
 */
export async function buildDonationXdr(options: DonationXdrOptions): Promise<string> {
  const { source, destination, amount, memo, config } = options;

  // Loaded on demand: the library is only needed in the browser, on a click.
  const { Account, Asset, BASE_FEE, Memo, Operation, TransactionBuilder } = await import("@stellar/stellar-base");

  const res = await fetch(`${config.horizonUrl}/accounts/${source}`);
  if (res.status === 404) {
    throw new Error(`Your wallet account does not exist on the ${config.network} network yet. Fund it first.`);
  }
  if (!res.ok) {
    throw new Error("Could not read your account from the Stellar network. Please try again.");
  }
  const account = new Account(source, (await res.json()).sequence);

  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount }))
    .setTimeout(180);

  if (memo) builder.addMemo(Memo.text(memo));
  return builder.build().toXDR();
}
