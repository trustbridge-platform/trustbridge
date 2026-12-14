/** Wallets that can sign a transaction in the browser today. */
export const SIGNING_WALLETS = ["freighter", "lobstr"] as const;

export function canSignWith(provider: string | null): boolean {
  return !!provider && (SIGNING_WALLETS as readonly string[]).includes(provider);
}

function errorMessage(error: unknown, fallback: string): string {
  if (!error) return fallback;
  if (typeof error === "string") return error;
  const message = (error as { message?: string }).message;
  return message || fallback;
}

/**
 * Ask the connected wallet to sign a transaction and return the signed XDR.
 * Each wallet package is loaded on demand because they only exist in the
 * browser and are only needed in response to a click.
 */
export async function signWithWallet(
  provider: string | null,
  xdr: string,
  options: { address: string; networkPassphrase: string },
): Promise<string> {
  if (provider === "freighter") {
    const { signTransaction } = await import("@stellar/freighter-api");
    const result = await signTransaction(xdr, {
      networkPassphrase: options.networkPassphrase,
      address: options.address,
    });
    if (result.error) throw new Error(errorMessage(result.error, "Freighter did not sign the transaction."));
    if (!result.signedTxXdr) throw new Error("Freighter returned no signature.");
    return result.signedTxXdr;
  }

  if (provider === "lobstr") {
    // Lobstr signs for the network currently selected inside the extension.
    const { signTransaction } = await import("@lobstrco/signer-extension-api");
    const signed: unknown = await signTransaction(xdr);
    if (typeof signed === "string" && signed) return signed;
    const maybe = signed as { signedXDR?: string; signedTxXdr?: string } | null;
    const value = maybe?.signedTxXdr ?? maybe?.signedXDR;
    if (value) return value;
    throw new Error("Lobstr did not sign the transaction.");
  }

  throw new Error("Signing is not supported for this wallet yet. Connect Freighter or Lobstr to donate.");
}
