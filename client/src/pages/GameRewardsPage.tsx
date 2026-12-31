import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation } from "@tanstack/react-query";
import {
  Ticket,
  Gift,
  Check,
  Copy,
  Sparkles,
  ExternalLink,
  Lock,
  CheckCircle2,
  Coins,
  CreditCard,
} from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import {
  REWARD_TIERS,
  TOKEN_PACKAGES,
  useGameTokens,
  applyEarnedPointsToBalance,
  calculateTokenPurchasePoints,
  type GameRewardTicket,
} from "@/components/GameRewardsBar";

export default function GameRewardsPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const { tokens, setTokens, purchasedCardsCount, tickets, isLoading } = useGameTokens(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [claimingTier, setClaimingTier] = useState<number | null>(null);
  const [customDollars, setCustomDollars] = useState<string>("10");

  const walletDollars = user ? (user.balance / 100).toFixed(2) : "0.00";
  const customCalc = calculateTokenPurchasePoints({
    amountDollars: parseFloat(customDollars),
  });

  const buyTokensMutation = useMutation({
    mutationFn: async (payload: { packageId?: string; amountDollars?: number }) => {
      const expected = calculateTokenPurchasePoints(payload);
      const res = await apiRequest("POST", "/api/games/buy-tokens", payload);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.message || "Unable to purchase tokens.");
      }
      return {
        ...(body as {
          tokens: number;
          tokensAdded: number;
          earnedTokens?: number;
          costCents: number;
          newBalance: number;
        }),
        expectedAdded: expected.tokensToAdd,
      };
    },
    onSuccess: (result) => {
      const { totalTokens, addedTokens } = applyEarnedPointsToBalance({
        tokens: result.tokens,
        tokensAdded: result.tokensAdded ?? result.earnedTokens ?? result.expectedAdded,
        newWalletBalance: result.newBalance,
      });
      toast({
        title: `🪙 +${addedTokens.toLocaleString()} Reward Points Added!`,
        description: `Your new point balance is ${totalTokens.toLocaleString()} Points.`,
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Token Purchase Failed",
        description: err.message.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    },
  });

  const claimMutation = useMutation({
    mutationFn: async (tier: number) => {
      setClaimingTier(tier);
      const res = await apiRequest("POST", "/api/games/redeem-ticket", { tier });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload.message || "Unable to claim reward.");
      }
      return payload as {
        tokens: number;
        ticket: GameRewardTicket;
        orderId: string;
      };
    },
    onSuccess: (result) => {
      setTokens(result.tokens);
      queryClient.invalidateQueries({ queryKey: ["/api/games/state"] });
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
      toast({
        title: `🎉 Claimed ${result.ticket.cardsCount} ${
          result.ticket.cardsCount === 1 ? "Card" : "Cards"
        } Reward!`,
        description: `Ticket ${result.ticket.ticketCode} redeemed and added to your Orders (#${result.orderId}).`,
      });
    },
    onError: (err: Error) => {
      toast({
        title: "Unable to claim reward",
        description: err.message.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    },
    onSettled: () => {
      setClaimingTier(null);
    },
  });

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    toast({ title: "Card details copied to clipboard!" });
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleCustomBuy = () => {
    const val = parseFloat(customDollars);
    if (!Number.isFinite(val) || val < 1) {
      toast({
        title: "Enter at least $1.00",
        description: "Minimum custom token purchase is $1.00 (200 points).",
        variant: "destructive",
      });
      return;
    }
    buyTokensMutation.mutate({ amountDollars: val });
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      {/* Top Game & Rewards Switcher */}
      <div className="gui-panel mx-auto max-w-5xl flex flex-wrap items-center justify-center gap-2 p-2.5">
        <Link
          href="/games/hi-or-low"
          className="gui-btn gui-btn-white h-9 px-3.5 text-xs"
          data-testid="link-game-hilow"
        >
          Hi or Low
        </Link>
        <Link
          href="/games/blackjack"
          className="gui-btn gui-btn-white h-9 px-3.5 text-xs"
          data-testid="link-game-blackjack"
        >
          Blackjack
        </Link>
        <Link
          href="/games/texas-holdem"
          className="gui-btn gui-btn-white h-9 px-3.5 text-xs"
          data-testid="link-game-holdem"
        >
          Texas Hold&apos;em
        </Link>
        <Link
          href="/games/rewards"
          className="gui-btn gui-btn-orange h-9 px-3.5 text-xs"
          data-testid="link-game-rewards"
        >
          <Ticket className="h-3.5 w-3.5" />
          <span>🎟️ Ticket Rewards ({tokens.toLocaleString()} pts)</span>
        </Link>
      </div>

      {/* Main Rewards Container */}
      <div className="gui-panel mx-auto w-full max-w-5xl overflow-hidden">
        {/* Header & Point Balance */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-6 py-5 sm:px-8">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider text-[#5c3d00]">
              <Sparkles className="h-4 w-4" />
              🎯 Games · 3-Tier Ticket Rewards
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#232931] tracking-tight">
              Collect Reward Points &amp; Claim Free Cards
            </h1>
            <p className="text-sm font-semibold text-[#232931]/80 max-w-xl">
              Collect reward points by{" "}
              <Link href="/cards" className="font-extrabold text-[#177db8] underline hover:text-[#232931]">
                purchasing from the Cards section
              </Link>{" "}
              (<span className="font-extrabold text-[#232931]">+1,000 pts per card</span>) or by{" "}
              <span className="font-extrabold text-[#232931]">buying tokens</span> below. Once your point total meets a tier&apos;s threshold, the{" "}
              <span className="font-extrabold text-[#c93f18]">Claim Reward</span> button becomes enabled.
            </p>
          </div>

          <div className="shrink-0 rounded-2xl border-[2.5px] border-[#232931] bg-white px-5 py-3.5 text-left md:text-right shadow-[0_3px_0_#232931]">
            <span className="block text-xs font-extrabold uppercase tracking-wider text-[#5c6672]">
              Your Current Point Total
            </span>
            <span
              className="font-display text-2xl sm:text-3xl font-bold text-[#232931] tabular-nums"
              data-testid="text-rewards-page-points"
            >
              💰 {isLoading ? "..." : `${tokens.toLocaleString()} Points`}
            </span>
            {purchasedCardsCount > 0 && (
              <span className="block text-[11px] text-[#177db8] font-bold mt-0.5">
                {purchasedCardsCount} card{purchasedCardsCount === 1 ? "" : "s"} purchased from Cards section
              </span>
            )}
          </div>
        </div>

        <div className="p-5 sm:p-8 space-y-8">
          {/* How to Collect Reward Points: 1) Purchase Cards OR 2) Buy Tokens */}
          <div
            id="buy-tokens"
            className="grid grid-cols-1 lg:grid-cols-3 gap-4 gui-panel-cream p-5"
            data-testid="section-collect-points"
          >
            {/* Option 1: Purchase from Cards Section */}
            <div className="gui-panel p-4 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="gui-counter-blue px-2.5 py-0.5 text-[11px] uppercase tracking-wider">
                  <CreditCard className="mr-1.5 h-3.5 w-3.5" />
                  Method 1 · Cards Section
                </div>
                <h2 className="font-display text-lg font-bold text-[#232931]">
                  Purchase from Buy Cards
                </h2>
                <p className="text-xs font-medium text-[#5c6672] leading-relaxed">
                  Every card you purchase in the{" "}
                  <span className="text-[#232931] font-bold">Cards section</span> automatically awards{" "}
                  <span className="text-[#c93f18] font-extrabold">+1,000 Reward Points</span> (or 100 pts per $1 spent) directly to your game token balance.
                </p>
              </div>
              <Link
                href="/cards"
                className="gui-btn gui-btn-blue w-full py-3 px-4 text-xs uppercase tracking-wider"
                data-testid="btn-go-buy-cards"
              >
                <CreditCard className="h-4 w-4" />
                <span>Go to Buy Cards (+1,000 Pts / Card)</span>
              </Link>
            </div>

            {/* Option 2: Buy Tokens Directly */}
            <div className="lg:col-span-2 gui-panel p-4 flex flex-col justify-between gap-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider text-[#f05d30]">
                    <Coins className="h-4 w-4" />
                    Method 2 · Buy Tokens Directly
                  </div>
                  <h2 className="font-display text-lg font-bold text-[#232931]">
                    Buy Game Tokens / Reward Points
                  </h2>
                </div>
                <div className="text-xs font-semibold text-[#5c6672] gui-panel-cream px-3 py-1.5">
                  Wallet Balance: <span className="text-[#232931] font-extrabold">${walletDollars}</span> ·{" "}
                  <Link href="/deposit" className="text-[#177db8] font-bold underline hover:text-[#232931]">
                    Deposit
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {TOKEN_PACKAGES.map((pkg) => (
                  <button
                    key={pkg.id}
                    type="button"
                    disabled={buyTokensMutation.isPending}
                    onClick={() => buyTokensMutation.mutate({ packageId: pkg.id })}
                    className="gui-panel-cream p-3 text-left flex flex-col justify-between gap-2 transition-transform hover:-translate-y-0.5 group disabled:opacity-50"
                    data-testid={`btn-rewards-buy-package-${pkg.id}`}
                  >
                    <div>
                      <span className="gui-counter-blue px-2 py-0.5 text-[10px] uppercase tracking-wider mb-1.5">
                        {pkg.badge}
                      </span>
                      <div className="font-display text-base font-bold text-[#232931]">
                        🪙 +{pkg.tokens.toLocaleString()}
                      </div>
                      <div className="text-[11px] font-medium text-[#5c6672]">
                        New Total: {(tokens + pkg.tokens).toLocaleString()} pts
                      </div>
                    </div>
                    <div className="gui-btn gui-btn-yellow w-full py-1.5 text-xs">
                      {pkg.priceLabel}
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t-2 border-dashed border-[#cbd5e1]">
                <div className="space-y-0.5">
                  <span className="block text-xs text-[#232931] font-bold">
                    Or Buy Custom Token Amount ($1.00 = 200 Points):
                  </span>
                  {customCalc.tokensToAdd > 0 && (
                    <span
                      className="block text-[11px] text-[#177db8] font-extrabold"
                      data-testid="text-rewards-custom-points-preview"
                    >
                      +{customCalc.tokensToAdd.toLocaleString()} Points · New Balance:{" "}
                      {(tokens + customCalc.tokensToAdd).toLocaleString()} Points
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#f05d30] font-extrabold text-xs">
                      $
                    </span>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={customDollars}
                      onChange={(e) => setCustomDollars(e.target.value)}
                      className="gui-input h-9 w-24 pl-6 pr-2 text-xs font-bold"
                      data-testid="input-rewards-custom-dollars"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={buyTokensMutation.isPending}
                    onClick={handleCustomBuy}
                    className="gui-btn gui-btn-orange h-9 px-3.5 text-xs disabled:opacity-50"
                    data-testid="btn-rewards-buy-custom"
                  >
                    Buy{" "}
                    {customCalc.tokensToAdd > 0
                      ? `+${customCalc.tokensToAdd.toLocaleString()} Points`
                      : "Tokens"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 3 Reward Tiers Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {REWARD_TIERS.map((tier) => {
              const isEligible = tokens >= tier.pointsCost;
              const progressPct = Math.min(
                100,
                Math.floor((tokens / tier.pointsCost) * 100),
              );
              const pointsNeeded = Math.max(0, tier.pointsCost - tokens);
              const isThisTierClaiming =
                claimMutation.isPending && claimingTier === tier.tier;

              return (
                <div
                  key={tier.tier}
                  className={`${tier.accent} p-5 flex flex-col justify-between gap-5 transition-all ${
                    isEligible ? "ring-2 ring-[#22c55e]" : ""
                  }`}
                  data-testid={`reward-tier-card-${tier.tier}`}
                >
                  <div className="space-y-3.5">
                    {/* Tier Header */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-display text-xs font-bold uppercase tracking-wider text-[#232931]">
                        <Ticket className="h-4 w-4" />
                        {tier.name}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-md border-2 border-[#232931] uppercase ${
                          isEligible
                            ? "bg-[#22c55e] text-white"
                            : "bg-white text-[#232931]"
                        }`}
                        data-testid={`status-tier-${tier.tier}`}
                      >
                        {isEligible ? (
                          <>
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Unlocked</span>
                          </>
                        ) : (
                          <>
                            <Lock className="h-3 w-3" />
                            <span>{progressPct}%</span>
                          </>
                        )}
                      </span>
                    </div>

                    {/* Reward Value & Required Threshold */}
                    <div className="bg-white rounded-xl p-4 border-2 border-[#232931] shadow-[0_2px_0_#232931] space-y-1">
                      <div className="text-xs uppercase font-extrabold tracking-wider text-[#5c6672]">
                        Eligible Reward
                      </div>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-display text-3xl font-bold text-[#232931]">
                          🎁 {tier.rewardLabel}
                        </span>
                        <span className="font-display text-sm font-bold text-[#f05d30] tabular-nums">
                          {tier.pointsCost.toLocaleString()} Points
                        </span>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs font-bold">
                        <span className="text-[#5c6672]">Progress</span>
                        <span className="text-[#232931] tabular-nums">
                          {Math.min(tokens, tier.pointsCost).toLocaleString()} /{" "}
                          {tier.pointsCost.toLocaleString()} pts
                        </span>
                      </div>
                      <div className="gui-progress-track">
                        <div
                          className="gui-progress-fill transition-all duration-300"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <p className="text-xs font-semibold text-[#5c6672] pt-0.5">
                        {isEligible
                          ? `Threshold met! You have enough points to claim ${tier.rewardLabel}.`
                          : `Need ${pointsNeeded.toLocaleString()} more points (buy cards or buy tokens above).`}
                      </p>
                    </div>
                  </div>

                  {/* Conditional Claim Reward Button */}
                  <button
                    type="button"
                    disabled={!isEligible || claimMutation.isPending}
                    aria-disabled={!isEligible || claimMutation.isPending}
                    onClick={() => {
                      if (isEligible && !claimMutation.isPending) {
                        claimMutation.mutate(tier.tier);
                      }
                    }}
                    className={`w-full py-3 px-4 text-sm uppercase tracking-wider flex items-center justify-center gap-2 ${
                      isEligible
                        ? `${tier.btnClass}`
                        : "gui-btn gui-btn-white opacity-55 cursor-not-allowed"
                    }`}
                    data-testid={`btn-claim-reward-${tier.tier}`}
                  >
                    {isThisTierClaiming ? (
                      <span>Claiming Reward...</span>
                    ) : (
                      <>
                        <Gift className="h-4 w-4" />
                        <span>Claim Reward</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Claimed Tickets History */}
          <div className="border-t-2 border-dashed border-[#cbd5e1] pt-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-bold uppercase tracking-wider text-[#232931] flex items-center gap-2">
                <Gift className="h-4 w-4 text-[#f05d30]" />
                Your Claimed Reward Tickets ({tickets.length})
              </h2>
              <Link
                href="/orders"
                className="font-display text-xs font-bold text-[#177db8] hover:text-[#232931]"
              >
                View All Orders →
              </Link>
            </div>

            {tickets.length === 0 ? (
              <div className="gui-panel-cream p-6 text-center text-sm font-medium text-[#5c6672]">
                You haven&apos;t claimed any reward tickets yet. Collect 6,000, 12,000, or 28,000 points by purchasing from the{" "}
                <Link href="/cards" className="text-[#177db8] font-bold underline">
                  Cards section
                </Link>{" "}
                or buying tokens above, then click{" "}
                <span className="text-[#232931] font-extrabold">Claim Reward</span>!
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {tickets.map((tk) => {
                  const isCopied = copiedId === tk.ticketCode;
                  return (
                    <div
                      key={tk.id}
                      className="gui-panel-cream p-4 space-y-2.5 text-left"
                      data-testid={`claimed-ticket-${tk.id}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-bold text-[#232931]">
                          {tk.ticketCode}
                        </span>
                        <span className="gui-counter-blue text-[11px]">
                          Tier {tk.tier} · {tk.cardsCount}{" "}
                          {tk.cardsCount === 1 ? "Card" : "Cards"} (
                          {tk.pointsCost.toLocaleString()} pts)
                        </span>
                      </div>
                      <pre className="text-xs font-mono text-[#232931] bg-white border-2 border-[#232931] rounded-lg p-2.5 overflow-x-auto whitespace-pre-wrap break-all">
                        {tk.deliveryContent}
                      </pre>
                      <div className="flex items-center justify-between pt-1">
                        <button
                          type="button"
                          onClick={() => handleCopy(tk.ticketCode, tk.deliveryContent)}
                          className="gui-btn gui-btn-yellow h-8 px-3 text-xs"
                          data-testid={`btn-copy-ticket-${tk.id}`}
                        >
                          {isCopied ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-[#15803d]" />
                              <span className="text-[#15803d]">Copied!</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy Cards</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setLocation(`/order/${tk.orderId}`)}
                          className="inline-flex items-center gap-1 text-xs font-bold text-[#177db8] hover:text-[#232931]"
                        >
                          <span>Order #{tk.orderId}</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
