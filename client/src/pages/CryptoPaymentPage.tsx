import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRoute } from "wouter";
import QRCode from "qrcode";
import { Check, Copy, Loader2 } from "lucide-react";
import { applyEarnedPointsToBalance } from "@/components/GameRewardsBar";
import { apiFetch } from "@/lib/queryClient";

type PaymentDetails = {
  paymentId: string;
  amount: number;
  currency: string;
  purpose: "deposit" | "order";
  status: string;
  payAddress: string;
  payAmount: string;
  payCurrency: string;
  network: string | null;
  payinExtraId: string | null;
  expiresAt: string | null;
};

async function loadJson(url: string) {
  const response = await apiFetch(url);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || "Unable to load payment details.");
  return body;
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy to clipboard"
      className="gui-btn gui-btn-yellow h-11 w-11 shrink-0 p-0"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check className="h-5 w-5 text-[#15803d]" /> : <Copy className="h-5 w-5" />}
    </button>
  );
}

export default function CryptoPaymentPage() {
  const [, params] = useRoute("/crypto-payment/:paymentId");
  const paymentId = params?.paymentId ?? "";
  const [qrCode, setQrCode] = useState("");
  const details = useQuery<PaymentDetails>({
    queryKey: ["/api/payments/crypto", paymentId],
    queryFn: () => loadJson(`/api/payments/crypto/${encodeURIComponent(paymentId)}`),
    enabled: Boolean(paymentId),
  });
  const status = useQuery<{ status: string; tokens?: number }>({
    queryKey: ["/api/payments/crypto/status", paymentId],
    queryFn: () => loadJson(`/api/payments/crypto/${encodeURIComponent(paymentId)}/status`),
    enabled: Boolean(paymentId),
    refetchInterval: 5000,
  });

  useEffect(() => {
    if (status.data?.status === "completed" && typeof status.data.tokens === "number") {
      applyEarnedPointsToBalance({ tokens: status.data.tokens });
    }
  }, [status.data?.status, status.data?.tokens]);

  useEffect(() => {
    const address = details.data?.payAddress;
    if (!address) return;
    let active = true;
    QRCode.toDataURL(address, { width: 300, margin: 1, errorCorrectionLevel: "M" })
      .then(value => { if (active) setQrCode(value); })
      .catch(() => { if (active) setQrCode(""); });
    return () => { active = false; };
  }, [details.data?.payAddress]);

  if (details.isLoading) {
    return <div className="mx-auto flex min-h-[55vh] max-w-xl items-center justify-center gap-3 font-bold text-white"><Loader2 className="h-5 w-5 animate-spin text-[#ffdc66]" />Loading real payment instructions…</div>;
  }
  if (details.isError || !details.data) {
    return <div className="mx-auto max-w-xl px-4 py-16"><div className="gui-alert gui-alert-error p-5 text-center font-bold">{details.error?.message || "Payment instructions are unavailable."}</div></div>;
  }

  const payment = details.data;
  const networkName = payment.network || payment.payCurrency.toUpperCase();
  const expires = payment.expiresAt ? new Date(payment.expiresAt) : null;
  const rawStatus = (status.data?.status || payment.status || "waiting").toLowerCase();

  let statusBadgeClass = "gui-alert-info";
  let statusDisplayLabel = "Waiting for Payment";
  let isSettled = false;

  if (["confirming", "partially_paid", "sending"].includes(rawStatus)) {
    statusBadgeClass = "gui-alert-warning";
    statusDisplayLabel = "Confirming Transaction...";
  } else if (["finished", "completed", "confirmed"].includes(rawStatus)) {
    statusBadgeClass = "gui-alert-success";
    statusDisplayLabel = "Payment Received & Completed";
    isSettled = true;
  } else if (["failed", "expired", "refunded"].includes(rawStatus)) {
    statusBadgeClass = "gui-alert-error";
    statusDisplayLabel = "Payment Expired or Failed";
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-7">
      <section className="gui-panel overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-4 sm:px-7">
          <div>
            <h1 className="font-display text-2xl font-bold text-[#232931] sm:text-3xl">Crypto Payment</h1>
            <p className="mt-0.5 text-xs font-bold text-[#232931]/75">Send the exact amount using the selected network. Live verification active.</p>
          </div>
          <span className={`gui-alert inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-extrabold capitalize ${statusBadgeClass}`}>
            {!isSettled && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {statusDisplayLabel}
          </span>
        </header>

        <div className="space-y-5 p-5 sm:p-7">
          <div className="gui-panel-cream grid grid-cols-2 gap-3 p-4 text-sm sm:grid-cols-3">
            <div><p className="text-[11px] font-bold uppercase text-[#617389]">Currency</p><p className="mt-0.5 font-extrabold text-[#232931]">{payment.currency}</p></div>
            <div><p className="text-[11px] font-bold uppercase text-[#617389]">Network</p><p className="mt-0.5 font-extrabold text-[#232931]">{networkName}</p></div>
            <div><p className="text-[11px] font-bold uppercase text-[#617389]">Coin</p><p className="mt-0.5 font-extrabold text-[#232931]">{payment.payCurrency.toUpperCase()}</p></div>
            <div><p className="text-[11px] font-bold uppercase text-[#617389]">Amount</p><p className="mt-0.5 font-black text-[#f05d30]">${(payment.amount / 100).toFixed(2)}</p></div>
            <div className="col-span-2"><p className="text-[11px] font-bold uppercase text-[#617389]">Track ID</p><p className="mt-0.5 break-all font-mono text-xs font-bold text-[#232931]">{payment.paymentId}</p></div>
            <div className="col-span-2 sm:col-span-3"><p className="text-[11px] font-bold uppercase text-[#617389]">Expires</p><p className="mt-0.5 font-bold text-[#232931]">{expires && !Number.isNaN(expires.getTime()) ? expires.toLocaleString() : "Not provided by payment provider"}</p></div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Deposit Address</span>
            <span className="flex items-stretch gap-2">
              <span className="gui-panel-cream min-w-0 flex-1 break-all px-3 py-3 font-mono text-sm font-bold text-[#232931]">{payment.payAddress}</span>
              <CopyButton value={payment.payAddress} />
            </span>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Pay Amount</span>
            <span className="flex items-stretch gap-2">
              <span className="gui-panel-cream flex min-w-0 flex-1 items-center px-3 py-3 font-mono text-sm font-bold text-[#232931]">
                <span className="break-all">{payment.payAmount} {payment.payCurrency.toUpperCase()}</span>
              </span>
              <CopyButton value={payment.payAmount} />
            </span>
          </label>
          {payment.payinExtraId && (
            <label className="block space-y-1.5">
              <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Memo / destination tag</span>
              <span className="flex items-stretch gap-2">
                <span className="gui-panel-cream min-w-0 flex-1 break-all px-3 py-3 font-mono text-sm font-bold text-[#232931]">{payment.payinExtraId}</span>
                <CopyButton value={payment.payinExtraId} />
              </span>
            </label>
          )}

          <div>
            <p className="mb-2 text-xs font-extrabold uppercase tracking-wide text-[#232931]">QR Code</p>
            <div className="flex min-h-64 items-center justify-center rounded-2xl border-[3px] border-[#232931] bg-[#f1f5f9] p-5">
              {qrCode
                ? <img src={qrCode} alt={`QR code for ${payment.payCurrency.toUpperCase()} payment address`} className="h-60 w-60 max-w-full rounded-xl border-[3px] border-[#232931] bg-white p-2 shadow-[0_3px_0_#232931]" />
                : <Loader2 className="h-6 w-6 animate-spin text-[#2ca6ea]" />}
            </div>
          </div>

          <div className="gui-alert gui-alert-info p-4 text-sm font-semibold leading-6">
            <strong>Important:</strong> Only send {payment.payCurrency.toUpperCase()} using the {networkName} network to this address. Sending other coins or using another network may result in permanent loss.
          </div>
        </div>
      </section>
    </main>
  );
}
