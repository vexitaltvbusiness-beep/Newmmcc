import { FormEvent, useState } from "react";
import { CheckCircle2, Gift, Loader2, ShieldCheck, WalletCards, XCircle } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useWallet } from "@/hooks/use-wallet";

type RedemptionResult = {
  amountAdded: number;
  newBalance: number;
};

export default function RedeemCodePage() {
  const { user } = useAuth();
  const { redeemCode } = useWallet();
  const [code, setCode] = useState("");
  const [result, setResult] = useState<RedemptionResult | null>(null);
  const [error, setError] = useState("");

  const displayedBalance = result?.newBalance ?? user?.balance ?? 0;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedCode = code.trim().toUpperCase();
    if (!normalizedCode) {
      setError("Enter a code to continue.");
      return;
    }

    setError("");
    redeemCode.mutate(normalizedCode, {
      onSuccess: (data) => {
        setResult(data);
        setCode("");
      },
      onError: (err) => {
        setResult(null);
        setError(err instanceof Error ? err.message : "Unable to redeem this code.");
      },
    });
  }

  return (
    <main className="mx-auto w-full max-w-[600px] px-4 pb-16 pt-6 sm:px-6">
      <header className="mb-6">
        <span className="gui-counter-blue px-2.5 py-0.5 text-[11px] uppercase tracking-wider">Wallet</span>
        <h1 className="gui-canvas-title mt-2 text-3xl font-bold">Redeem Code</h1>
        <p className="gui-canvas-subtitle mt-1 text-sm font-medium">Add balance to your FoxyCards account with a balance code.</p>
      </header>

      <section className="gui-panel-gold p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-display text-xs font-bold uppercase tracking-wide text-[#5c3d00]">Current Balance</p>
            <p className="mt-1 font-display text-4xl font-bold tabular-nums text-[#232931]" data-testid="text-redeem-balance">
              ${(displayedBalance / 100).toFixed(2)}
            </p>
          </div>
          <span className="gui-badge-coin h-12 w-12 shrink-0">
            <WalletCards className="h-6 w-6" />
          </span>
        </div>
      </section>

      <form onSubmit={handleSubmit} className="gui-panel mt-4 p-5">
        <label htmlFor="redeem-code" className="mb-2 block font-display text-sm font-bold text-[#232931]">
          Balance Code
        </label>
        <input
          id="redeem-code"
          value={code}
          onChange={(event) => {
            setCode(event.target.value.toUpperCase());
            setError("");
            setResult(null);
          }}
          placeholder="VOUCH-XXXXXXXX"
          autoComplete="off"
          spellCheck={false}
          className="gui-input h-12 w-full px-3.5 font-mono text-sm font-bold tracking-wide"
          data-testid="input-redeem-code"
        />
        <p className="mt-2 text-xs font-semibold text-[#5c6672]">Codes are case-insensitive and can only be used once.</p>

        {error && (
          <div className="gui-alert gui-alert-error mt-4" role="alert">
            <XCircle className="h-5 w-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div className="gui-alert gui-alert-success mt-4" role="status">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 border-[#232931] bg-white text-[#16a34a]">
              <CheckCircle2 className="h-4 w-4" />
            </span>
            <div>
              <p className="font-display text-sm font-bold">Code redeemed successfully!</p>
              <p className="text-xs font-semibold">
                ${(result.amountAdded / 100).toFixed(2)} was added to your balance.
              </p>
            </div>
          </div>
        )}

        <button
          type="submit"
          disabled={redeemCode.isPending || !code.trim()}
          className="gui-btn gui-btn-orange mt-5 h-11 w-full text-sm"
          data-testid="button-redeem-code"
        >
          {redeemCode.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
          {redeemCode.isPending ? "Redeeming..." : "Redeem Code"}
        </button>
      </form>

      <div className="gui-alert gui-alert-info mt-4">
        <ShieldCheck className="h-5 w-5 shrink-0" />
        <p className="text-xs font-semibold leading-relaxed">
          Balance codes are issued by FoxyCards admins. Once redeemed, the value is added directly to your account and the code cannot be used again.
        </p>
      </div>
    </main>
  );
}
