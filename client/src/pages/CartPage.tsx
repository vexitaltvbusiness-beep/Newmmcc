import { useState, useEffect } from "react";
import { useCart } from "@/hooks/use-cart";
import { useAuth } from "@/hooks/use-auth";
import { Input } from "@/components/ui/input";
import { ShoppingCart, ArrowRight, Loader2, Wallet, Copy, X, Clock, Tag, Check } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { SiCashapp, SiBitcoin } from "@/components/BrandIcons";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { api } from "@shared/routes";
import { useCryptoCurrencies } from "@/hooks/use-crypto-currencies";
import {
  calculateShopRewardPoints,
  applyEarnedPointsToBalance,
  useGameTokens,
} from "@/components/GameRewardsBar";

type PaymentMethod = "balance" | "cashapp" | "crypto";

interface AppliedDiscount {
  id: number;
  code: string;
  type: "percent" | "fixed";
  value: number;
  discountAmount: number;
}

function CashAppModal({ orderId, total, paymentNote, cashappTag, onClose }: {
  orderId: string;
  total: number;
  paymentNote: string;
  cashappTag: string;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const copy = (val: string, label: string) => {
    navigator.clipboard.writeText(val).then(() => toast({ title: `${label} copied` }));
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#232931]/75 px-4">
      <div className="gui-panel w-full max-w-sm overflow-hidden">
        <div className="flex items-center justify-between border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-4 py-3">
          <div className="flex items-center gap-2">
            <SiCashapp className="h-5 w-5 text-[#15803d]" />
            <span className="font-display text-base font-bold text-[#232931]">CashApp Payment</span>
          </div>
          <button onClick={onClose} className="gui-circle-btn gui-btn-orange h-8 w-8" aria-label="Close modal">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5">
          <p className="text-xs font-semibold text-[#4b5563] leading-relaxed">
            Send the exact amount below to the CashApp tag. You <strong className="text-[#232931]">must</strong> include the note — it's how we match your order.
          </p>

          <div className="space-y-2">
            <div className="gui-panel-cream flex items-center justify-between px-3 py-2.5">
              <div>
                <p className="text-[10px] font-bold uppercase text-[#617389] mb-0.5">Send to</p>
                <p className="text-sm font-extrabold text-[#2ca6ea]">{cashappTag || "$YourCashTag"}</p>
              </div>
              <button onClick={() => copy(cashappTag, "CashApp tag")} className="gui-btn gui-btn-yellow h-8 w-8 p-0" aria-label="Copy tag">
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="gui-panel-cream flex items-center justify-between px-3 py-2.5">
              <div>
                <p className="text-[10px] font-bold uppercase text-[#617389] mb-0.5">Amount</p>
                <p className="text-sm font-extrabold text-[#232931]">${(total / 100).toFixed(2)}</p>
              </div>
              <button onClick={() => copy((total / 100).toFixed(2), "Amount")} className="gui-btn gui-btn-yellow h-8 w-8 p-0" aria-label="Copy amount">
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="gui-alert gui-alert-warning flex items-center justify-between px-3 py-2.5">
              <div>
                <p className="text-[10px] font-bold uppercase mb-0.5">Note (required)</p>
                <p className="text-sm font-extrabold font-mono">{paymentNote}</p>
              </div>
              <button onClick={() => copy(paymentNote, "Note")} className="gui-btn gui-btn-blue h-8 w-8 p-0" aria-label="Copy note">
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="gui-alert gui-alert-info flex items-start gap-2 px-3 py-2.5">
            <Clock className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
            <p className="text-xs font-semibold leading-relaxed">
              Order <span className="font-mono font-extrabold">{orderId}</span> is pending. It takes <strong>up to 4 hours</strong> to be pushed after payment. If not received, contact support.
            </p>
          </div>

          <button
            className="gui-btn gui-btn-orange w-full h-10 text-xs"
            onClick={onClose}
          >
            Done — I've sent it
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CartPage() {
  const { items, removeItem, total, clearCart } = useCart();
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [couponCode, setCouponCode] = useState("");
  const [appliedDiscount, setAppliedDiscount] = useState<AppliedDiscount | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>("cashapp");
  const [cryptoCurrency, setCryptoCurrency] = useState("");
  const [cashappModal, setCashappModal] = useState<{ orderId: string; total: number; paymentNote: string; cashappTag: string } | null>(null);
  const cryptoCurrencies = useCryptoCurrencies();

  const cartTotal = total();
  const discountAmount = appliedDiscount?.discountAmount ?? 0;
  const discountedTotal = Math.max(0, cartTotal - discountAmount);
  const userBalance = user?.balance || 0;

  const { data: rankData } = useQuery<any>({ queryKey: ["/api/user/rank"], enabled: !!user });
  const rankDiscountPct = rankData?.discountPct ?? 0;
  const rankDiscountAmount = rankDiscountPct > 0 ? Math.round(discountedTotal * rankDiscountPct / 100) : 0;
  const finalTotal = Math.max(0, discountedTotal - rankDiscountAmount);

  const { tokens: currentPoints } = useGameTokens(0);
  const totalCartQuantity = items.reduce((sum, item) => sum + Math.max(1, item.quantity || 1), 0);
  const checkoutPoints = items.length > 0 ? calculateShopRewardPoints(totalCartQuantity, finalTotal) : 0;

  const hasEnoughBalance = userBalance >= finalTotal;

  const { data: enabledMethods } = useQuery<Record<string, boolean>>({
    queryKey: ["/api/payment-methods"],
  });
  const cashappEnabled = enabledMethods?.cashapp !== false;
  const walletEnabled = enabledMethods?.wallet !== false;
  const cryptoEnabled = enabledMethods?.crypto !== false;

  const { data: manualMethods } = useQuery<{
    cashapp: { enabled: boolean; tag: string; fee: number };
  }>({ queryKey: ["/api/site-settings/manual-payments"] });

  const feePercentFor = (m: PaymentMethod) => m === "cashapp" ? (manualMethods?.cashapp?.fee ?? 0) : 0;

  useEffect(() => {
    if (selectedMethod === "cashapp" && !cashappEnabled) {
      setSelectedMethod(walletEnabled ? "balance" : cryptoEnabled ? "crypto" : "balance");
    }
    if (selectedMethod === "balance" && !walletEnabled) {
      setSelectedMethod(cashappEnabled ? "cashapp" : cryptoEnabled ? "crypto" : "balance");
    }
    if (selectedMethod === "crypto" && !cryptoEnabled) {
      setSelectedMethod(walletEnabled ? "balance" : cashappEnabled ? "cashapp" : "balance");
    }
  }, [cashappEnabled, walletEnabled, cryptoEnabled, selectedMethod]);

  // Clear discount if cart changes
  useEffect(() => {
    if (appliedDiscount) setAppliedDiscount(null);
  }, [cartTotal]);

  const validateDiscountMutation = useMutation({
    mutationFn: async (code: string) => {
      const res = await apiRequest("POST", "/api/discount/validate", { code, cartTotal });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Invalid code");
      }
      return res.json();
    },
    onSuccess: (data: AppliedDiscount) => {
      setAppliedDiscount(data);
      setCouponCode("");
      const label = data.type === "percent" ? `${data.value}% off` : `$${(data.value / 100).toFixed(2)} off`;
      toast({ title: `Discount applied — ${label}`, description: `You save $${(data.discountAmount / 100).toFixed(2)}` });
    },
    onError: (e: any) => {
      toast({ title: "Code not valid", description: e.message, variant: "destructive" });
    },
  });

  const processorFeePercent = selectedMethod === "balance" ? 0 : feePercentFor(selectedMethod);
  const processorFee = Math.round(finalTotal * processorFeePercent / 100);
  const dueTotal = finalTotal + processorFee;

  const cashappOrderMutation = useMutation({
    mutationFn: async () => {
      const cartItems = items.map(i => ({ variantId: i.variantId, quantity: i.quantity }));
      const res = await apiRequest("POST", "/api/orders/cashapp", {
        items: cartItems,
        discountCodeId: appliedDiscount?.id ?? null,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Order failed");
      }
      return res.json();
    },
    onSuccess: (data) => {
      clearCart();
      setCashappModal({
        orderId: data.order?.orderId || data.orderId || "N/A",
        total: data.order?.total ?? dueTotal,
        paymentNote: data.paymentNote || data.order?.orderId || "",
        cashappTag: data.cashappTag || "",
      });
    },
    onError: (e: any) => {
      toast({ title: "Checkout failed", description: e.message || "Could not create order.", variant: "destructive" });
    },
  });

  const balanceOrderMutation = useMutation({
    mutationFn: async () => {
      const cartItems = items.map(i => ({ variantId: i.variantId, quantity: i.quantity }));
      const res = await apiRequest("POST", api.orders.create.path, {
        items: cartItems,
        discountCodeId: appliedDiscount?.id ?? null,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Order failed");
      }
      return res.json();
    },
    onSuccess: (data: any) => {
      const { totalTokens, addedTokens } = applyEarnedPointsToBalance({
        tokens: data?.tokens,
        earnedTokens: data?.earnedTokens ?? checkoutPoints,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      clearCart();
      toast({
        title: "Order placed!",
        description:
          addedTokens > 0
            ? `+${addedTokens.toLocaleString()} Reward Points added! New point balance: ${totalTokens.toLocaleString()} pts.`
            : "Your order has been placed and will be fulfilled soon.",
      });
      setLocation("/orders");
    },
    onError: (e: any) => {
      toast({ title: "Checkout failed", description: e.message || "Could not create order.", variant: "destructive" });
    },
  });

  const cryptoOrderMutation = useMutation({
    mutationFn: async () => {
      const cartItems = items.map(i => ({ variantId: i.variantId, quantity: i.quantity }));
      const res = await apiRequest("POST", "/api/orders/crypto", {
        items: cartItems,
        discountCodeId: appliedDiscount?.id ?? null,
        payCurrency: cryptoCurrency,
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.message || "Order failed");
      }
      return res.json();
    },
    onSuccess: (data) => {
      clearCart();
      try {
        sessionStorage.setItem("lastCryptoPaymentId", data.paymentId);
        sessionStorage.setItem("lastCryptoPurpose", "order");
        if (data.order?.id) sessionStorage.setItem("lastCryptoOrderId", String(data.order.id));
      } catch {}
      setLocation(`/crypto-payment/${encodeURIComponent(data.paymentId)}`);
    },
    onError: (e: any) => {
      toast({ title: "Checkout failed", description: e.message || "Could not create order.", variant: "destructive" });
    },
  });

  const isPending = cashappOrderMutation.isPending || balanceOrderMutation.isPending || cryptoOrderMutation.isPending;

  const handleCheckout = () => {
    if (!user) return setLocation("/auth");
    if (selectedMethod === "crypto" && !cryptoCurrency) {
      toast({ title: "Choose a cryptocurrency", description: "Select a supported coin/network before continuing.", variant: "destructive" });
      return;
    }
    if (selectedMethod === "balance") {
      if (!hasEnoughBalance) {
        toast({ title: "Insufficient balance", description: `You need $${(finalTotal / 100).toFixed(2)} but have $${(userBalance / 100).toFixed(2)}.`, variant: "destructive" });
        return;
      }
      balanceOrderMutation.mutate();
    } else if (selectedMethod === "cashapp") {
      cashappOrderMutation.mutate();
    } else if (selectedMethod === "crypto") {
      cryptoOrderMutation.mutate();
    }
  };

  const handleApplyCoupon = () => {
    const trimmed = couponCode.trim();
    if (!trimmed) return;
    if (!user) { toast({ title: "Sign in to apply a discount code", variant: "destructive" }); return; }
    validateDiscountMutation.mutate(trimmed);
  };

  if (items.length === 0 && !cashappModal) {
    return (
      <div className="flex flex-col items-center justify-center py-20 px-4">
        <div className="gui-panel max-w-sm w-full p-8 text-center space-y-5">
          <div className="mx-auto h-20 w-20 rounded-full border-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] shadow-[0_3px_0_#232931] flex items-center justify-center">
            <ShoppingCart className="h-9 w-9 text-[#232931]" />
          </div>
          <div className="space-y-1">
            <h2 className="font-display text-2xl font-bold text-[#232931]">Your cart is empty</h2>
            <p className="text-sm font-semibold text-[#617389]">Add some products to get started.</p>
          </div>
          <Link href="/">
            <button className="gui-btn gui-btn-orange mx-auto px-5 h-11 text-sm gap-2" data-testid="button-browse-shop">
              Browse Shop <ArrowRight className="h-4 w-4" />
            </button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      {cashappModal && (
        <CashAppModal
          orderId={cashappModal.orderId}
          total={cashappModal.total}
          paymentNote={cashappModal.paymentNote}
          cashappTag={cashappModal.cashappTag}
          onClose={() => { setCashappModal(null); setLocation("/orders"); }}
        />
      )}

      <div className="max-w-lg mx-auto w-full px-4 py-6 space-y-4 pb-20">

        {/* Products header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h1 className="gui-canvas-title text-2xl sm:text-3xl">Your Cart</h1>
            <span className="gui-counter-blue">{items.length}</span>
          </div>
          <span className="gui-canvas-subtitle text-xs">Swipe/scroll to view each product</span>
        </div>

        {/* Product list */}
        <div className="gui-panel overflow-hidden divide-y-2 divide-dashed divide-[#cbd5e1]">
          {items.map((item) => (
            <div key={`v-${item.variantId}`} className="flex items-center gap-3 px-3.5 py-3" data-testid={`card-cart-item-${item.variantId}`}>
              <div className="h-11 w-11 rounded-xl border-2 border-[#232931] bg-[#ffdc66] overflow-hidden flex-shrink-0 flex items-center justify-center shadow-[0_2px_0_#232931]">
                {item.image ? (
                  <img src={item.image} alt={item.productName} className="h-full w-full object-contain p-1" />
                ) : (
                  <span className="text-sm font-black text-[#232931]">{item.productName?.charAt(0)}</span>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-extrabold text-[#232931] leading-tight truncate">{item.productName}</p>
                <p className="text-xs font-semibold text-[#617389] mt-0.5">{item.variantName} · Qty: {item.quantity}</p>
                <p className="text-sm font-black text-[#f05d30] mt-0.5">${((item.price * item.quantity) / 100).toFixed(2)}</p>
              </div>
              <button
                onClick={() => removeItem(item.variantId)}
                className="gui-btn gui-btn-orange flex-shrink-0 px-3 h-8 text-xs"
                data-testid={`button-remove-item-${item.variantId}`}
              >
                Remove
              </button>
            </div>
          ))}
        </div>

        {/* Coupon input */}
        <div className="space-y-2">
          {appliedDiscount ? (
            <div className="gui-alert gui-alert-success flex items-center justify-between px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <Check className="h-4 w-4" />
                <div>
                  <p className="text-xs font-extrabold">{appliedDiscount.code}</p>
                  <p className="text-[11px] font-semibold">
                    {appliedDiscount.type === "percent" ? `${appliedDiscount.value}% off` : `$${(appliedDiscount.value / 100).toFixed(2)} off`}
                    {" · "}saves ${(appliedDiscount.discountAmount / 100).toFixed(2)}
                  </p>
                </div>
              </div>
              <button onClick={() => setAppliedDiscount(null)} className="gui-btn gui-btn-white h-7 w-7 p-0" aria-label="Remove coupon">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Input
                placeholder="Enter discount code"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleApplyCoupon()}
                className="gui-input flex-1 text-xs h-10"
                data-testid="input-coupon"
              />
              <button
                onClick={handleApplyCoupon}
                disabled={validateDiscountMutation.isPending || !couponCode.trim()}
                className="gui-btn gui-btn-blue px-4 h-10 text-xs disabled:opacity-50 gap-1.5"
                data-testid="button-apply-coupon"
              >
                {validateDiscountMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Tag className="h-3.5 w-3.5" />}
                Apply
              </button>
            </div>
          )}
        </div>

        {/* Checkout summary */}
        <div className="gui-panel overflow-hidden">
          <div className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-4 py-3">
            <h3 className="font-display text-lg font-bold text-[#232931]">User Checkout</h3>
          </div>

          <div className="p-4 divide-y-2 divide-dashed divide-[#cbd5e1]">
            <div className="flex justify-between py-2.5 text-xs font-bold">
              <span className="text-[#617389]">Subtotal</span>
              <span className="text-[#232931]">${(cartTotal / 100).toFixed(2)}</span>
            </div>
            {appliedDiscount && (
              <div className="flex justify-between py-2.5 text-xs font-bold">
                <span className="text-[#15803d] flex items-center gap-1">
                  <Tag className="h-3 w-3" /> Discount ({appliedDiscount.code})
                </span>
                <span className="text-[#15803d]">-${(discountAmount / 100).toFixed(2)}</span>
              </div>
            )}
            {rankDiscountAmount > 0 && (
              <div className="flex justify-between py-2.5 text-xs font-bold">
                <span className="text-[#0369a1] flex items-center gap-1">
                  <Tag className="h-3 w-3" /> Rank discount ({rankDiscountPct}% · {rankData?.rank?.toUpperCase()})
                </span>
                <span className="text-[#0369a1]">-${(rankDiscountAmount / 100).toFixed(2)}</span>
              </div>
            )}
            {processorFee > 0 && (
              <div className="flex justify-between py-2.5 text-xs font-bold">
                <span className="text-[#617389]">Processing fee ({processorFeePercent}%)</span>
                <span className="text-[#232931]">+${(processorFee / 100).toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between py-3 text-sm font-black">
              <span className="text-[#232931]">Total</span>
              <span className="text-[#f05d30]">${(dueTotal / 100).toFixed(2)}</span>
            </div>
            <div className="flex justify-between py-2.5 text-xs font-bold" data-testid="row-checkout-points-earned">
              <span className="text-[#b45309]">Reward Points Earned</span>
              <span className="text-[#b45309]" data-testid="text-checkout-points-earned">
                +{checkoutPoints.toLocaleString()} pts
              </span>
            </div>
            <div className="flex justify-between py-2.5 text-xs font-bold" data-testid="row-checkout-new-points-balance">
              <span className="text-[#15803d]">New Point Balance After Checkout</span>
              <span className="text-[#15803d]" data-testid="text-checkout-new-points-balance">
                {(currentPoints + checkoutPoints).toLocaleString()} pts
              </span>
            </div>
          </div>
        </div>

        {/* Payment processor */}
        <div>
          <p className="text-xs font-extrabold uppercase tracking-wide text-white drop-shadow-[0_1px_0_#232931] mb-2">Select Payment Processor</p>
          <div className="space-y-2">
            {cashappEnabled && (
              <button
                onClick={() => setSelectedMethod("cashapp")}
                data-testid="button-payment-cashapp"
                className={`gui-btn w-full justify-start gap-3 px-3.5 py-2.5 h-12 ${
                  selectedMethod === "cashapp" ? "gui-btn-orange" : "gui-btn-yellow"
                }`}
              >
                <div className={`h-4 w-4 rounded-full border-2 border-[#232931] bg-white flex-shrink-0 flex items-center justify-center`}>
                  {selectedMethod === "cashapp" && <div className="h-2 w-2 rounded-full bg-[#232931]" />}
                </div>
                <SiCashapp className={`h-4 w-4 flex-shrink-0 ${selectedMethod === "cashapp" ? "text-white" : "text-[#15803d]"}`} />
                <span className="flex-1 text-left text-xs font-extrabold">CashApp</span>
                <span className="text-[11px] font-bold opacity-90">
                  {feePercentFor("cashapp") > 0 ? `${feePercentFor("cashapp")}% Fee` : "0% Fee"}
                </span>
              </button>
            )}

            {cryptoEnabled && (
              <button
                onClick={() => setSelectedMethod("crypto")}
                data-testid="button-payment-crypto"
                className={`gui-btn w-full justify-start gap-3 px-3.5 py-2.5 h-12 ${
                  selectedMethod === "crypto" ? "gui-btn-orange" : "gui-btn-yellow"
                }`}
              >
                <div className={`h-4 w-4 rounded-full border-2 border-[#232931] bg-white flex-shrink-0 flex items-center justify-center`}>
                  {selectedMethod === "crypto" && <div className="h-2 w-2 rounded-full bg-[#232931]" />}
                </div>
                <SiBitcoin className={`h-4 w-4 flex-shrink-0 ${selectedMethod === "crypto" ? "text-white" : "text-[#b45309]"}`} />
                <span className="flex-1 text-left text-xs font-extrabold">Crypto</span>
                <span className="text-[11px] font-bold opacity-90">0% Fee</span>
              </button>
            )}

            {walletEnabled && (
              <button
                onClick={() => setSelectedMethod("balance")}
                data-testid="button-payment-balance"
                className={`gui-btn w-full justify-start gap-3 px-3.5 py-2.5 h-12 ${
                  selectedMethod === "balance" ? "gui-btn-orange" : "gui-btn-yellow"
                }`}
              >
                <div className={`h-4 w-4 rounded-full border-2 border-[#232931] bg-white flex-shrink-0 flex items-center justify-center`}>
                  {selectedMethod === "balance" && <div className="h-2 w-2 rounded-full bg-[#232931]" />}
                </div>
                <Wallet className="h-4 w-4 flex-shrink-0" />
                <span className="flex-1 text-left text-xs font-extrabold">Balance</span>
                <span className="text-[11px] font-bold opacity-90">0% Fee</span>
                <span className={`rounded-md border border-[#232931] px-1.5 py-0.5 text-[10px] font-black ${hasEnoughBalance ? "bg-[#dcfce7] text-[#15803d]" : "bg-[#fee2e2] text-[#b91c1c]"}`}>
                  ${(userBalance / 100).toFixed(2)}
                </span>
              </button>
            )}
          </div>
        </div>

        {selectedMethod === "crypto" && (
          <label className="block space-y-1.5">
            <span className="text-xs font-extrabold uppercase tracking-wide text-white drop-shadow-[0_1px_0_#232931]">Coin / network</span>
            <select
              value={cryptoCurrency}
              onChange={event => setCryptoCurrency(event.target.value)}
              className="gui-input w-full px-3 py-2.5 text-sm"
              data-testid="select-cart-crypto-currency"
            >
              <option value="">{cryptoCurrencies.isLoading ? "Loading supported currencies..." : "Select coin / network"}</option>
              {(cryptoCurrencies.data ?? []).map(currency => <option key={currency} value={currency}>{currency.toUpperCase()}</option>)}
            </select>
            {cryptoCurrencies.isError && <span className="gui-alert gui-alert-error block px-3 py-2 text-xs">{cryptoCurrencies.error.message}</span>}
          </label>
        )}

        {/* Proceed to Payment */}
        <button
          className="gui-btn gui-btn-orange w-full h-12 text-sm disabled:opacity-50 uppercase tracking-wider gap-2"
          disabled={isPending}
          onClick={handleCheckout}
          data-testid="button-proceed-payment"
        >
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          Proceed to Payment
        </button>

      </div>
    </>
  );
}
