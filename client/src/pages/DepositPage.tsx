import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useCryptoCurrencies } from "@/hooks/use-crypto-currencies";
import { apiRequest } from "@/lib/queryClient";
import QRCode from "qrcode";
import {
  Loader2, Copy, Check, Clock, CheckCircle2, XCircle, AlertTriangle,
  RefreshCw, ExternalLink, Send, Minus, Plus, ChevronDown
} from "lucide-react";
import { SiBitcoin, SiCashapp } from "@/components/BrandIcons";
import { formatDate } from "@/lib/date-utils";
import { getSafeHref } from "@/lib/safeUrl";

type ManualMethod = "cashapp" | "venmo" | "zelle" | "chime" | "applepay";
type Method = "crypto" | ManualMethod;

type Deposit = {
  id: string;
  type: string;
  amount: number;
  status: string;
  paymentId?: string;
  checkoutUrl?: string;
  paymentNote?: string;
  createdAt: string;
};

type ManualResult = { note: string; handle: string; amount: number; method: Method; depositId: string };
type ManualMethodConfig = { enabled: boolean; handle?: string; tag?: string; fee: number };

function LetterIcon({ letter, className = "", style }: { letter: string; className?: string; style?: React.CSSProperties }) {
  return <span className={`flex items-center justify-center font-black ${className}`} style={style}>{letter}</span>;
}

const BONUS_TIERS = [
  { min: 100,  max: 249,  bonus: "+10%", example: "$100 → $110"     },
  { min: 250,  max: 499,  bonus: "+13%", example: "$250 → $282.50"  },
  { min: 500,  max: 999,  bonus: "+16%", example: "$500 → $580"     },
  { min: 1000, max: 2499, bonus: "+20%", example: "$1,000 → $1,200" },
  { min: 2500, max: 4999, bonus: "+25%", example: "$2,500 → $3,125" },
  { min: 5000, max: null, bonus: "+30%", example: "$5,000 → $6,500" },
];

function methodColor(type: string) {
  if (type === "cashapp") return "#00D632";
  if (type === "venmo") return "#3D95CE";
  if (type === "zelle") return "#9B59E8";
  if (type === "chime") return "#00D632";
  if (type === "applepay") return "#d9d9d9";
  return "#F7931A";
}
function methodLabel(type: string) {
  if (type === "cashapp") return "CashApp";
  if (type === "venmo") return "Venmo";
  if (type === "zelle") return "Zelle";
  if (type === "chime") return "Chime";
  if (type === "applepay") return "Apple Cash";
  return "Crypto";
}

function CopyBtn({ value, className = "", children }: { value: string; className?: string; children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => { navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
      className={`gui-btn gui-btn-yellow flex items-center justify-center h-9 w-9 flex-shrink-0 ${className}`}
      data-testid="btn-copy"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-[#15803d]" /> : <Copy className="h-3.5 w-3.5" />}
      {children && (copied ? "Copied" : children)}
    </button>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (["completed","delivering","fulfilled"].includes(status))
    return <span className="inline-flex items-center gap-1 rounded-md border-2 border-[#232931] bg-[#dcfce7] px-1.5 py-0.5 text-[10px] font-bold text-[#15803d]"><CheckCircle2 className="h-3 w-3" />credited</span>;
  if (["failed","expired"].includes(status))
    return <span className="inline-flex items-center gap-1 rounded-md border-2 border-[#232931] bg-[#fee2e2] px-1.5 py-0.5 text-[10px] font-bold text-[#b91c1c]"><XCircle className="h-3 w-3" />{status}</span>;
  if (status === "underpaid")
    return <span className="inline-flex items-center gap-1 rounded-md border-2 border-[#232931] bg-[#fef3c7] px-1.5 py-0.5 text-[10px] font-bold text-[#b45309]"><AlertTriangle className="h-3 w-3" />underpaid</span>;
  return <span className="inline-flex items-center gap-1 rounded-md border-2 border-[#232931] bg-[#e0f2fe] px-1.5 py-0.5 text-[10px] font-bold text-[#0369a1]"><Clock className="h-3 w-3" />pending</span>;
}

function manualPaymentUrl(method: ManualMethod, handle: string) {
  const recipient = handle.trim();
  if (method === "cashapp") {
    const tag = recipient.replace(/^\$+/, "");
    return tag ? `https://cash.app/$${encodeURIComponent(tag)}` : null;
  }
  if (method === "venmo") {
    const username = recipient.replace(/^@/, "");
    return /^[A-Za-z0-9_-]+$/.test(username) ? `https://venmo.com/u/${encodeURIComponent(username)}` : null;
  }
  return null;
}

function PaymentQr({ value }: { value: string }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    let current = true;
    QRCode.toDataURL(value, { width: 260, margin: 1, errorCorrectionLevel: "M" })
      .then(url => { if (current) setSrc(url); })
      .catch(() => { if (current) setSrc(""); });
    return () => { current = false; };
  }, [value]);
  if (!src) return <div className="h-52 w-52 animate-pulse rounded-xl border-2 border-[#232931] bg-[#e2e8f0]" aria-label="Preparing payment QR code" />;
  return <img src={src} alt="Scan to open the configured payment recipient" className="h-52 w-52 rounded-xl border-[3px] border-[#232931] bg-white p-2 shadow-[0_3px_0_#232931]" />;
}

function DepositRow({ deposit }: { deposit: Deposit }) {
  const isCredited = ["completed","delivering","fulfilled"].includes(deposit.status);
  const color = methodColor(deposit.type);
  return (
    <div className="gui-panel flex items-center justify-between px-3 py-2.5">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="w-8 h-8 rounded-full border-2 border-[#232931] flex items-center justify-center text-xs font-black flex-shrink-0 shadow-[0_2px_0_#232931]" style={{ background: color, color: deposit.type === "applepay" ? "#232931" : "#fff" }}>
          {deposit.type === "crypto" ? "₿" : deposit.type.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-mono font-extrabold text-[#232931]">
              {deposit.amount > 0 ? `$${(deposit.amount / 100).toFixed(2)}` : "pending"}
            </span>
            <StatusBadge status={deposit.status} />
          </div>
          <p className="text-[11px] font-semibold text-[#617389]">{methodLabel(deposit.type)} · {formatDate(deposit.createdAt)}</p>
        </div>
      </div>
      {getSafeHref(deposit.checkoutUrl, { allowRelative: false }) && !isCredited && (
        <a
          href={getSafeHref(deposit.checkoutUrl, { allowRelative: false })!}
          target="_blank"
          rel="noopener noreferrer"
          className="gui-btn gui-btn-blue ml-2 h-8 w-8 p-0 flex-shrink-0"
        >
          <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}


/* ── MANUAL DEPOSIT PANEL ── */
function ManualDepositPanel({ result, status, onReset }: { result: ManualResult; status: string; onReset: () => void }) {
  const color = methodColor(result.method);
  const name = methodLabel(result.method);
  const payUrl = manualPaymentUrl(result.method as ManualMethod, result.handle);
  const isComplete = ["completed", "paid", "delivering", "fulfilled"].includes(status);
  const needsReview = ["failed", "expired", "cancelled", "refunded"].includes(status);

  return (
    <div className="gui-panel overflow-hidden">
      <div className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] p-4 sm:p-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border-[2.5px] border-[#232931] text-lg font-black shadow-[0_2px_0_#232931]" style={{ background: color, color: result.method === "applepay" ? "#232931" : "#fff" }}>
            {name.slice(0, 1)}
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-[#232931]">{name} deposit</h2>
            <p className="text-xs font-semibold text-[#232931]/80">Send the exact amount and include the payment note.</p>
          </div>
        </div>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {payUrl && (
          <div className="flex justify-center rounded-xl border-2 border-[#232931] bg-[#f1f5f9] p-4">
            <PaymentQr value={payUrl} />
          </div>
        )}

        <div className="gui-alert gui-alert-info p-3.5">
          <p className="text-sm font-semibold leading-6">
            <span className="font-extrabold">Important: </span>
            Send only through {name}. Include the exact payment note so staff can match and confirm your deposit.
          </p>
        </div>

        <div className="space-y-3">
          <CopyField label={result.method === "cashapp" ? "Cash App tag" : result.method === "applepay" ? "Apple Cash recipient" : `${name} recipient`} value={result.handle} />
          <CopyField label="Note to include" value={result.note} accent={color} />
          <CopyField label="Amount to send" value={(result.amount / 100).toFixed(2)} prefix="$" />
        </div>

        <div className={`gui-alert flex min-h-12 items-center justify-center gap-2 px-4 text-sm font-bold ${isComplete ? "gui-alert-success" : needsReview ? "gui-alert-warning" : "gui-alert-info"}`}>
          {isComplete ? <CheckCircle2 className="h-4 w-4" /> : needsReview ? <AlertTriangle className="h-4 w-4" /> : <Clock className="h-4 w-4 animate-pulse" />}
          {isComplete ? "Deposit confirmed" : needsReview ? "Payment needs review" : "Waiting for confirmation"}
        </div>
        <div className="gui-panel-cream flex min-h-11 items-center justify-center px-4 text-sm font-semibold text-[#232931]">
          {isComplete ? "Your balance has been updated." : needsReview ? "Contact support for help with this deposit." : "Waiting for staff to confirm your payment…"}
        </div>
        <p className="text-center text-xs font-semibold text-[#617389]">This page checks for confirmation automatically.</p>

        <button onClick={onReset} className="gui-btn gui-btn-white w-full h-10 text-sm" data-testid="btn-new-deposit">
          Create another deposit
        </button>
      </div>
    </div>
  );
}

function CopyField({ label, value, prefix, accent }: { label: string; value: string; prefix?: string; accent?: string }) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">{label}</p>
      <div className="gui-panel-cream flex min-h-14 items-center gap-3 px-3">
        {prefix && <span className="text-sm font-black text-[#617389]">{prefix}</span>}
        <p className="min-w-0 flex-1 break-all font-mono text-sm font-bold text-[#232931]" style={accent ? { color: accent === "#d9d9d9" ? "#232931" : accent } : undefined}>{value || "Not configured"}</p>
        {value && <CopyBtn value={value} className="h-9 w-auto gap-1.5 px-3 text-xs"><span>Copy</span></CopyBtn>}
      </div>
    </div>
  );
}
/* ══════════════════════════════════════════════
   MAIN DEPOSIT PAGE
══════════════════════════════════════════════ */
export default function DepositPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [, setLocation] = useLocation();

  const [selectedOption, setSelectedOption] = useState<string | null>("crypto");
  const [amountInput, setAmountInput] = useState("");
  const [cryptoCurrency, setCryptoCurrency] = useState("");
  const [manualResult, setManualResult] = useState<ManualResult | null>(null);
  const cryptoCurrencies = useCryptoCurrencies();

  const { data: paymentMethods } = useQuery<Record<string, boolean>>({
    queryKey: ["/api/payment-methods"],
  });

  const { data: manualMethods } = useQuery<{
    cashapp: ManualMethodConfig;
    venmo: ManualMethodConfig;
    zelle: ManualMethodConfig;
    chime: ManualMethodConfig;
    applepay: ManualMethodConfig;
  }>({ queryKey: ["/api/site-settings/manual-payments"] });

  const { data: minDeposits } = useQuery<Record<string, number>>({
    queryKey: ["/api/site-settings/min-deposits"],
  });

  const { data: deposits, refetch: refetchDeposits } = useQuery<Deposit[]>({
    queryKey: ["/api/deposits"],
    enabled: !!user,
    refetchInterval: 20000,
  });

  const cashappEnabled = paymentMethods?.cashapp !== false && manualMethods?.cashapp?.enabled !== false;
  const venmoEnabled = paymentMethods?.venmo === true && manualMethods?.venmo?.enabled === true;
  const zelleEnabled = paymentMethods?.zelle === true && manualMethods?.zelle?.enabled === true;
  const chimeEnabled = paymentMethods?.chime === true && manualMethods?.chime?.enabled === true;
  const applePayEnabled = paymentMethods?.applepay === true && manualMethods?.applepay?.enabled === true;

  const parsedAmount = parseFloat(amountInput) || 0;
  const minimumDeposit = selectedOption === "crypto"
    ? Math.max(1, minDeposits?.crypto ?? 0)
    : Math.max(0.01, minDeposits?.[selectedOption as ManualMethod] ?? 0.01);

  const recentDeposits = deposits?.slice(0, 15) ?? [];

  useEffect(() => {
    if (window.location.hash !== "#deposit-history") return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById("deposit-history")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [recentDeposits.length]);

  /* ── Crypto mutation ── */
  const cryptoMutation = useMutation({
    mutationFn: async () => {
      const amount = parsedAmount;
      const cryptoMin = Math.max(1, minDeposits?.crypto ?? 0);
      if (!amount || amount < cryptoMin) throw new Error(`Minimum deposit is $${cryptoMin.toFixed(2)}`);
      if (!cryptoCurrency) throw new Error("Choose a supported cryptocurrency.");
      const res = await apiRequest("POST", "/api/payments/crypto/create", {
        amount: String(Math.round(amount * 100)),
        purpose: "deposit",
        payCurrency: cryptoCurrency,
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        throw new Error(error.message || "Unable to create crypto payment.");
      }
      return res.json() as Promise<{ paymentId: string }>;
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/api/deposits"] });
      try {
        sessionStorage.setItem("lastCryptoPaymentId", data.paymentId);
        sessionStorage.setItem("lastCryptoPurpose", "deposit");
      } catch {}
      setLocation(`/crypto-payment/${encodeURIComponent(data.paymentId)}`);
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  /* ── Manual mutations ── */
  async function createManual(method: ManualMethod) {
    const amount = parsedAmount;
    if (!amount || amount < 0.01) throw new Error("Enter the amount you want to deposit");
    const min = minDeposits?.[method] ?? 0;
    if (min > 0 && amount < min) throw new Error(`Minimum deposit for ${methodLabel(method)} is $${min.toFixed(2)}`);
    const endpoint = method === "cashapp" ? "/api/orders/cashapp" : `/api/deposits/${method}`;
    const res = await apiRequest("POST", endpoint, { amount });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.message || `Unable to create ${methodLabel(method)} deposit`);
    }
    return res.json();
  }

  const manualMutation = useMutation({
    mutationFn: (method: ManualMethod) => createManual(method),
    onSuccess: (data, method) => {
      const config = manualMethods?.[method];
      setManualResult({
        note: data.paymentNote,
        handle: data.cashappTag || data.handle || config?.tag || config?.handle || "",
        amount: Math.round(parsedAmount * 100),
        method,
        depositId: `cashapp_${data.order.id}`,
      });
      qc.invalidateQueries({ queryKey: ["/api/deposits"] });
      qc.invalidateQueries({ queryKey: ["/api/orders"] });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });
  const isPending = cryptoMutation.isPending || manualMutation.isPending;

  function feeLabel(fee: number | undefined) {
    if (!fee || fee === 0) return "0% fee";
    return `${fee}% fee`;
  }

  const paymentOptions = [
    { id: "crypto", label: "Crypto", sub: cryptoCurrencies.data?.slice(0, 5).map(currency => currency.toUpperCase()).join(" · ") || "Provider-supported coins", Icon: SiBitcoin, color: "#F7931A", fee: "0% fee" },
    ...(cashappEnabled ? [{ id: "cashapp", label: "CashApp", sub: "instant", Icon: SiCashapp, color: "#00D632", fee: feeLabel(manualMethods?.cashapp?.fee) }] : []),
    ...(venmoEnabled ? [{ id: "venmo", label: "Venmo", sub: "instant", Icon: (props: any) => <LetterIcon {...props} letter="V" />, color: "#3D95CE", fee: feeLabel(manualMethods?.venmo?.fee) }] : []),
    ...(zelleEnabled ? [{ id: "zelle", label: "Zelle", sub: "instant", Icon: (props: any) => <LetterIcon {...props} letter="Z" />, color: "#9B59E8", fee: feeLabel(manualMethods?.zelle?.fee) }] : []),
    ...(chimeEnabled ? [{ id: "chime", label: "Chime", sub: "instant", Icon: (props: any) => <LetterIcon {...props} letter="C" />, color: "#00D632", fee: feeLabel(manualMethods?.chime?.fee) }] : []),
    ...(applePayEnabled ? [{ id: "applepay", label: "Apple Pay", sub: "Apple Cash", Icon: (props: any) => <LetterIcon {...props} letter="" />, color: "#d9d9d9", fee: feeLabel(manualMethods?.applepay?.fee) }] : []),
  ];

  const isSelectedCrypto = selectedOption === "crypto";

  function adjustAmount(delta: number) {
    const next = Math.max(0, Math.round((parsedAmount + delta) * 100) / 100);
    setAmountInput(next > 0 ? next.toFixed(2) : "");
  }

  function handleContinue() {
    if (!selectedOption) return;
    if (isSelectedCrypto) cryptoMutation.mutate();
    else if (["cashapp", "venmo", "zelle", "chime", "applepay"].includes(selectedOption)) {
      manualMutation.mutate(selectedOption as ManualMethod);
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex-1 max-w-lg mx-auto w-full px-4 py-6 space-y-4">

        {/* ── Page heading ── */}
        <div className="space-y-1">
          <h1 className="gui-canvas-title text-3xl sm:text-4xl">Deposit</h1>
          <p className="gui-canvas-subtitle text-sm">Deposit funds to your account</p>
        </div>

        {manualResult ? (
          <ManualDepositPanel
            result={manualResult}
            status={deposits?.find(deposit => deposit.id === manualResult.depositId)?.status ?? "pending"}
            onReset={() => { setManualResult(null); setSelectedOption("crypto"); setAmountInput(""); }}
          />
        ) : (
          <div className="gui-panel p-4 sm:p-5 space-y-4">
            {/* ── Payment method ── */}
            <div className="grid grid-cols-2 gap-2.5">
              {paymentOptions.map(opt => {
                const isActive = selectedOption === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => {
                      setSelectedOption(opt.id);
                      if (opt.id !== "crypto") setCryptoCurrency("");
                    }}
                    className={`gui-btn min-h-11 px-2.5 text-xs sm:text-sm ${
                      isActive ? "gui-btn-orange" : "gui-btn-yellow"
                    }`}
                    data-testid={`btn-payment-${opt.id}`}
                  >
                    {opt.id === "crypto" ? (
                      <span className="text-base leading-none" aria-hidden="true">🪙</span>
                    ) : (
                      <opt.Icon className="h-4 w-4 flex-shrink-0" style={{ color: isActive ? "#fff" : opt.color === "#d9d9d9" ? "#232931" : opt.color }} />
                    )}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {isSelectedCrypto && (
              <>
                {/* Live provider-supported currencies */}
                <label className="block space-y-1.5">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Coin / network</span>
                  <span className="relative block">
                    <select
                      value={cryptoCurrency}
                      onChange={e => setCryptoCurrency(e.target.value)}
                      className="gui-input appearance-none w-full h-11 px-3 pr-9 text-sm"
                      data-testid="select-crypto-currency"
                    >
                      <option value="">
                        {cryptoCurrencies.isLoading ? "Loading supported currencies..." : "Select coin / network..."}
                      </option>
                      {(cryptoCurrencies.data ?? []).map(currency => (
                        <option key={currency} value={currency}>{currency.toUpperCase()}</option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#232931]" />
                  </span>
                </label>
                {cryptoCurrencies.isError && (
                  <p className="gui-alert gui-alert-error px-3 py-2 text-xs font-bold" role="alert">
                    {cryptoCurrencies.error.message}
                  </p>
                )}
              </>
            )}

            {/* ── Amount ── */}
            <div className="space-y-1.5">
              <p className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Amount (USD)</p>
              <div className="grid grid-cols-[44px_minmax(0,1fr)_44px] gap-2 items-center">
                <button
                  type="button"
                  onClick={() => adjustAmount(-1)}
                  className="gui-circle-btn gui-btn-blue h-11 w-11"
                  aria-label="Decrease amount"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  placeholder="15.00"
                  value={amountInput}
                  onChange={e => setAmountInput(e.target.value)}
                  className="gui-input w-full h-11 px-3 text-center text-base font-extrabold"
                  data-testid="input-amount"
                />
                <button
                  type="button"
                  onClick={() => adjustAmount(1)}
                  className="gui-circle-btn gui-btn-orange h-11 w-11"
                  aria-label="Increase amount"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <p className="text-xs font-bold text-[#617389]">Minimum deposit: ${minimumDeposit.toFixed(2)}</p>
            </div>

            {/* ── Create deposit ── */}
            <button
              onClick={handleContinue}
              disabled={!selectedOption || isPending || !amountInput || parsedAmount <= 0}
              className="gui-btn gui-btn-orange w-full h-12 text-sm disabled:opacity-50"
              data-testid="btn-continue-deposit"
            >
              {isPending ? <><Loader2 className="h-4 w-4 animate-spin" /> Processing...</> : "Create Deposit"}
            </button>
          </div>
        )}

        {/* ── History ── */}
        {recentDeposits.length > 0 && (
          <div id="deposit-history" className="space-y-2.5 pt-2 scroll-mt-20">
            <div className="flex items-center justify-between">
              <p className="font-display text-lg font-bold text-white drop-shadow-[0_2px_0_#232931]">Deposit History</p>
              <button onClick={() => refetchDeposits()} className="gui-btn gui-btn-blue h-8 w-8 p-0 rounded-full" data-testid="btn-refresh-deposits" aria-label="Refresh deposits">
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-2">
              {recentDeposits.map(dep => <DepositRow key={dep.id} deposit={dep} />)}
            </div>
          </div>
        )}
      </div>

      {/* ── Footer ── */}
      <div className="border-t-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] py-5 px-4 text-center space-y-2 mt-8">
        <div className="flex items-center justify-center gap-5 text-xs font-extrabold text-[#232931] tracking-widest uppercase">
          <a href="https://t.me/+uh_mmVGlIZFjM2Ux" target="_blank" rel="noopener noreferrer" aria-label="Join FoxyCards on Telegram" data-testid="deposit-telegram-link"
            className="flex items-center justify-center h-7 w-7 rounded-full border-2 border-[#232931] bg-[#2ca6ea] shadow-[0_2px_0_#232931]">
            <Send className="h-3.5 w-3.5 text-white fill-white" />
          </a>
          <span>TOS</span>
          <span>FAQs</span>
        </div>
        <p className="text-xs font-bold text-[#232931]/80">© 2026 FoxyCards. All rights reserved</p>
      </div>
    </div>
  );
}
