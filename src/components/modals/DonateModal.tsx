import { useState, useEffect } from "react";
import { X, CheckCircle2, ArrowRight, Loader2, Heart, AlertTriangle, ExternalLink } from "lucide-react";
import { useApp } from "../AppContext";
import * as api from "@/services/api";
import { getNetworkConfig, type NetworkConfig } from "@/lib/stellarNetwork";
import { buildDonationXdr, normalizeAmount } from "@/lib/stellarPayment";
import { canSignWith, signWithWallet } from "@/lib/walletSigner";

const presets = [10, 25, 50, 100, 250];
const NETWORK_FEE_XLM = 0.00001;

type Phase = "amount" | "signing" | "submitting" | "done" | "error";

export default function DonateModal() {
  const { donateTarget, closeDonate, wallet, openWalletModal, isAuthenticated, notifyDonation, refreshBalance } = useApp();
  const [phase, setPhase] = useState<Phase>("amount");
  const [amount, setAmount] = useState<number>(25);
  const [custom, setCustom] = useState("");
  const [config, setConfig] = useState<NetworkConfig | null>(null);
  const [configError, setConfigError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);

  useEffect(() => {
    if (!donateTarget) return;
    setPhase("amount");
    setAmount(25);
    setCustom("");
    setError(null);
    setHash(null);
    setConfigError(false);
    getNetworkConfig().then(setConfig).catch(() => setConfigError(true));
  }, [donateTarget]);

  if (!donateTarget) return null;

  const finalAmount = custom ? Number(custom) || 0 : amount;
  const busy = phase === "signing" || phase === "submitting";

  // Why a donation cannot be made right now (null = ready).
  let blocker: string | null = null;
  if (!isAuthenticated) blocker = "Sign in to donate.";
  else if (!donateTarget.walletAddress) blocker = "This campaign has no donation wallet yet, so it cannot receive donations.";
  else if (configError) blocker = "Could not reach the TrustBridge API to check the Stellar network. Try again in a moment.";
  else if (wallet.connected && !canSignWith(wallet.provider)) blocker = "Signing is supported with Freighter and Lobstr. Reconnect using one of them to donate.";

  const donate = async () => {
    if (busy || !config || !wallet.address || !donateTarget.walletAddress) return;
    setError(null);
    try {
      const amountText = normalizeAmount(custom || amount);
      setPhase("signing");

      // The API accepts only a payment signed by the wallet saved on the profile.
      await api.updateProfile({ walletAddress: wallet.address });

      const xdr = await buildDonationXdr({
        source: wallet.address,
        destination: donateTarget.walletAddress,
        amount: amountText,
        memo: `TB-${donateTarget.id}`,
        config,
      });
      const signedXdr = await signWithWallet(wallet.provider, xdr, {
        address: wallet.address,
        networkPassphrase: config.networkPassphrase,
      });

      setPhase("submitting");
      const result = await api.donateToCampaign(String(donateTarget.id), { xdr: signedXdr });
      setHash(result.hash);
      setPhase("done");
      notifyDonation();
      refreshBalance();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The donation could not be completed.");
      setPhase("error");
    }
  };

  const onPrimary = () => {
    if (!wallet.connected) return openWalletModal();
    void donate();
  };

  const primaryLabel = !wallet.connected ? "Connect wallet to donate" : "Sign and donate";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4 bg-black/60 backdrop-blur-sm" onClick={busy ? undefined : closeDonate}>
      <div
        className="glass-strong rounded-2xl w-full max-w-md shadow-elegant"
        role="dialog"
        aria-modal="true"
        aria-label={`Donate to ${donateTarget.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-5 border-b border-white/10">
          <div>
            <div className="text-xs text-muted-foreground">Donate to</div>
            <div className="font-display font-semibold truncate">{donateTarget.title}</div>
          </div>
          <button
            onClick={closeDonate}
            disabled={busy}
            aria-label="Close"
            className="w-8 h-8 grid place-items-center rounded-md hover:bg-white/5 text-muted-foreground disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          {(phase === "amount" || phase === "error") && (
            <>
              {config && (
                <div
                  role="note"
                  className={`mb-4 rounded-lg border px-3 py-2 text-xs ${
                    config.network === "mainnet"
                      ? "border-rose-500/30 bg-rose-500/10 text-rose-200"
                      : "border-sky-500/30 bg-sky-500/10 text-sky-200"
                  }`}
                >
                  {config.network === "mainnet"
                    ? "Mainnet: this sends real XLM. Check the amount before you sign."
                    : "Test network: no real funds are used. Your wallet must be set to the Stellar test network."}
                </div>
              )}

              {phase === "error" && error && (
                <div role="alert" className="mb-4 flex gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="text-xs uppercase tracking-wider text-muted-foreground mb-3">Select amount (XLM)</div>
              <div className="grid grid-cols-3 gap-2 mb-4">
                {presets.map((p) => (
                  <button
                    key={p}
                    onClick={() => {
                      setAmount(p);
                      setCustom("");
                    }}
                    className={`h-11 rounded-lg border text-sm font-medium transition ${
                      !custom && amount === p ? "bg-primary/15 border-primary text-primary" : "border-white/10 hover:border-white/25"
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                placeholder="Custom amount"
                aria-label="Custom amount in XLM"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                className="w-full h-11 px-4 rounded-lg bg-white/5 border border-white/10 focus:border-primary outline-none text-sm"
              />
              <div className="mt-5 space-y-2 text-sm">
                <Row label="Amount" value={`${finalAmount} XLM`} />
                <Row label="Network fee" value={`${NETWORK_FEE_XLM} XLM`} />
                <Row label="Total" value={`${(finalAmount + NETWORK_FEE_XLM).toFixed(5)} XLM`} bold />
              </div>

              {blocker && (
                <p role="note" className="mt-4 text-xs text-amber-200">
                  {blocker}
                </p>
              )}

              <button
                disabled={finalAmount <= 0 || !!blocker || (!config && !configError)}
                onClick={onPrimary}
                className="mt-6 w-full h-11 rounded-xl bg-gradient-brand text-primary-foreground font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50 hover:shadow-glow transition"
              >
                {primaryLabel}
                <ArrowRight className="w-4 h-4" />
              </button>
            </>
          )}

          {busy && (
            <div className="py-10 text-center" aria-live="polite">
              <Loader2 className="w-10 h-10 mx-auto text-primary animate-spin mb-4" />
              <div className="font-medium">{phase === "signing" ? "Confirm in your wallet" : "Submitting to the Stellar network"}</div>
              <div className="text-xs text-muted-foreground mt-1">
                {phase === "signing" ? "Approve the payment in the wallet window." : "This usually takes a few seconds."}
              </div>
            </div>
          )}

          {phase === "done" && (
            <div className="py-8 text-center">
              <div className="w-16 h-16 rounded-full bg-emerald/20 grid place-items-center mx-auto mb-4 animate-float">
                <CheckCircle2 className="w-9 h-9 text-emerald" />
              </div>
              <div className="font-display text-xl font-semibold">Thank you!</div>
              <p className="text-sm text-muted-foreground mt-2 max-w-xs mx-auto">
                Your {finalAmount} XLM donation to <span className="text-foreground">{donateTarget.title}</span> was confirmed on the Stellar {config?.network === "mainnet" ? "network" : "test network"}.
              </p>
              {hash && config && (
                <a
                  href={`${config.explorerTxBaseUrl}${hash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex items-center gap-1 text-xs text-primary hover:underline break-all"
                >
                  View transaction {hash.slice(0, 8)}… <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <div className="mt-6 flex gap-2">
                <button onClick={closeDonate} className="flex-1 h-10 rounded-lg glass hover:border-white/25 transition text-sm">
                  Close
                </button>
                <button onClick={closeDonate} className="flex-1 h-10 rounded-lg bg-gradient-brand text-primary-foreground inline-flex items-center justify-center gap-2 text-sm">
                  <Heart className="w-4 h-4" /> Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={bold ? "font-semibold" : ""}>{value}</span>
    </div>
  );
}
