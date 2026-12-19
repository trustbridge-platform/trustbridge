import { useCallback, useEffect, useState } from "react";
import { ShieldCheck, CheckCircle2, Circle, Loader2 } from "lucide-react";
import * as api from "@/services/api";
import { useApp } from "@/components/AppContext";
import { getNetworkConfig } from "@/lib/stellarNetwork";
import { canSignWith, signWithWallet } from "@/lib/walletSigner";

const STROOPS = 10_000_000;

function xlm(stroops: unknown): string {
  const n = Number(stroops ?? 0) / STROOPS;
  return n.toLocaleString(undefined, { maximumFractionDigits: 7 });
}

function when(seconds: unknown): string {
  const n = Number(seconds ?? 0);
  return n ? new Date(n * 1000).toLocaleString() : "-";
}

export default function EscrowPanel({ campaignId, isCreator = false }: { campaignId: string; isCreator?: boolean }) {
  const { wallet, openWalletModal } = useApp();
  const [state, setState] = useState<"loading" | "none" | "error" | "ready">("loading");
  const [data, setData] = useState<any>(null);
  const [contractId, setContractId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdHash, setCreatedHash] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    api.getEscrowConfig().then((c) => setContractId(c?.contractId ?? null)).catch(() => {});
    try {
      const res = await api.getEscrowCampaign(campaignId);
      setData(res?.campaign ?? res);
      setState("ready");
    } catch (e) {
      const text = e instanceof Error ? e.message : "";
      if (text.includes("does not exist on-chain")) setState("none");
      else {
        setMessage(text || "Could not read the on-chain state.");
        setState("error");
      }
    }
  }, [campaignId]);

  useEffect(() => {
    void load();
  }, [load]);

  const createOnChain = async () => {
    if (creating) return;
    setCreateError(null);
    if (!wallet.connected || !wallet.address) {
      openWalletModal();
      return;
    }
    if (!canSignWith(wallet.provider)) {
      setCreateError("Signing is supported with Freighter and Lobstr. Reconnect using one of them.");
      return;
    }
    setCreating(true);
    try {
      // The API only accepts transactions from the wallet saved on the profile.
      await api.updateProfile({ walletAddress: wallet.address });
      const config = await getNetworkConfig();
      const { xdr } = await api.escrowPrepareCreate(campaignId, { milestones: [5000, 5000], reviewDays: 1 });
      const signed = await signWithWallet(wallet.provider, xdr, {
        address: wallet.address,
        networkPassphrase: config.networkPassphrase,
      });
      const result = await api.escrowSubmit(campaignId, signed);
      setCreatedHash(result?.hash ?? null);
      await load();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "Could not open the campaign on-chain.");
    } finally {
      setCreating(false);
    }
  };

  const milestones: number[] = Array.isArray(data?.milestones) ? data.milestones : [];
  const approved: boolean[] = Array.isArray(data?.approved) ? data.approved : [];
  const released: boolean[] = Array.isArray(data?.released) ? data.released : [];

  return (
    <div className="glass rounded-2xl p-6" data-testid="escrow-panel">
      <h3 className="font-display font-semibold mb-3 inline-flex items-center gap-2">
        <ShieldCheck className="w-5 h-5" /> On-chain escrow
      </h3>

      {state === "loading" && <p className="text-sm text-muted-foreground">Reading the contract...</p>}
      {state === "none" && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Not on-chain yet. Donations to this campaign are not held in the escrow contract.
          </p>
          {isCreator && (
            <button
              onClick={createOnChain}
              disabled={creating}
              className="h-10 px-4 rounded-lg bg-gradient-brand text-primary-foreground text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
            >
              {creating && <Loader2 className="w-4 h-4 animate-spin" />}
              {wallet.connected ? "Create on-chain (50% / 50%)" : "Connect wallet to create on-chain"}
            </button>
          )}
          {createError && <p role="alert" className="text-xs text-rose-300">{createError}</p>}
        </div>
      )}
      {state === "error" && <p className="text-sm text-rose-300">{message}</p>}

      {state === "ready" && (
        <div className="space-y-3 text-sm">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Held / raised</span>
            <span>{xlm(data?.raised)} XLM</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Goal</span>
            <span>{xlm(data?.goal)} XLM</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Funding closes</span>
            <span>{when(data?.funding_deadline)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Review closes</span>
            <span>{when(data?.review_deadline)}</span>
          </div>
          <div className="pt-2 border-t border-white/10 space-y-2">
            {milestones.map((bps, i) => (
              <div key={i} className="flex items-center justify-between">
                <span>
                  Milestone {i + 1} <span className="text-muted-foreground">({bps / 100}%)</span>
                </span>
                <span className="inline-flex items-center gap-3 text-xs">
                  <span className="inline-flex items-center gap-1">
                    {approved[i] ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Circle className="w-4 h-4 text-muted-foreground" />}
                    approved
                  </span>
                  <span className="inline-flex items-center gap-1">
                    {released[i] ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <Circle className="w-4 h-4 text-muted-foreground" />}
                    released
                  </span>
                </span>
              </div>
            ))}
          </div>
          {createdHash && <p className="text-[11px] text-muted-foreground break-all">Created in transaction {createdHash}</p>}
        </div>
      )}

      {contractId && (
        <p className="mt-4 text-[11px] text-muted-foreground break-all">Contract (testnet): {contractId}</p>
      )}
    </div>
  );
}
