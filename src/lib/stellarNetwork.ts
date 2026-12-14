import * as api from "@/services/api";

export type NetworkConfig = {
  network: "testnet" | "mainnet";
  networkPassphrase: string;
  horizonUrl: string;
  explorerTxBaseUrl: string;
};

let cached: Promise<NetworkConfig> | null = null;

/**
 * Ask the API which Stellar network it is connected to. Fetched once and
 * cached, so the browser can never build a transaction for a different network
 * than the one the server will verify and submit to.
 */
export function getNetworkConfig(): Promise<NetworkConfig> {
  if (!cached) {
    cached = api.getConfig().catch((err) => {
      cached = null; // allow a retry after a failure
      throw err;
    });
  }
  return cached;
}
