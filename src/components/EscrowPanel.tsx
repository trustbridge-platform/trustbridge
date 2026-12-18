import { useEffect, useState } from "react";
import { ShieldCheck, CheckCircle2, Circle } from "lucide-react";
import * as api from "@/services/api";

const STROOPS = 10_000_000;

function xlm(stroops: unknown): string {
  const n = Number(stroops ?? 0) / STROOPS;
  return n.toLocaleString(undefined, { maximumFractionDigits: 7 });
}

function when(seconds: unknown): string {
  const n = Number(seconds ?? 0);
  return n ? new Date(n * 1000).toLocaleString() : "-";
}

export default function EscrowPanel({ campaignId }: { campaignId: string }) {
  const [state, setState] = useState<"loading" | "none" | "error" | "ready">("loading");
  const [data, setData] = useState<any>(null);
  const [contractId, setContractId] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    api.getEscrowConfig().then((c) => !cancelled && setContractId(c?.contractId ?? null)).catch(() => {});
    api
      .getEscrowCampaign(campaignId)
      .then((res) => {
        if (cancelled) return;
        setData(res?.campaign ?? res);
        setState("ready");
      })
      .catch((e) => {
        if (cancelled) return;
        const text = e instanceof Error ? e.message : "";
        if (text.includes("does not exist on-chain")) setState("none");
        else {
          setMessage(text || "Could not read the on-chain state.");
          setState("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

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
        <p className="text-sm text-muted-foreground">
          Not on-chain yet. Donations to this campaign are not held in the escrow contract.
        </p>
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
        </div>
      )}

      {contractId && (
        <p className="mt-4 text-[11px] text-muted-foreground break-all">Contract (testnet): {contractId}</p>
      )}
    </div>
  );
}
