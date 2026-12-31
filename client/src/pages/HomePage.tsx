import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useOrders } from "@/hooks/use-orders";
import {
  Activity, ArrowUpRight, CheckCircle2, CircleAlert, CreditCard, MessageSquare,
  Package, ShoppingBag, Wallet, WalletCards,
} from "lucide-react";
import {
  Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";

type ActivityRow = { createdAt: string | Date; amount: number; type: string };
type DepositRow = { id: string; amount: number; status: string; createdAt: string | Date };
type DashboardTab = "overview" | "purchases" | "deposits";

const dateKey = (value: string | Date) => {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
const currency = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const parseTime = (value: string | Date) => new Date(value).getTime();

function isDepositOrder(order: any) {
  return ["cashapp", "venmo", "chime", "zelle"].includes(String(order.paymentMethod ?? "").toLowerCase())
    && !(order.items ?? []).length;
}

function makeDailyData(rows: ActivityRow[], days: number, type: "purchase" | "deposit") {
  const today = new Date();
  const dates = Array.from({ length: days }, (_, index) => {
    const date = new Date(today);
    date.setDate(date.getDate() - (days - index - 1));
    return date;
  });
  return dates.map((date) => {
    const key = dateKey(date);
    const matched = rows.filter((row) => dateKey(row.createdAt) === key);
    return {
      label: date.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
      count: matched.filter((row) => row.type === type || (type === "deposit" && ["manual_deposit", "pending"].includes(row.type))).length,
      amount: matched
        .filter((row) => type === "deposit"
          ? row.type === "deposit" || row.type === "manual_deposit"
          : row.type === type)
        .reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0) / 100,
    };
  });
}

function makeMonthlyData(rows: ActivityRow[], months: number, type: "purchase" | "deposit") {
  const now = new Date();
  const periods = Array.from({ length: months }, (_, index) => new Date(now.getFullYear(), now.getMonth() - months + index + 1, 1));
  return periods.map((date) => {
    const key = monthKey(date);
    const matched = rows.filter((row) => monthKey(new Date(row.createdAt)) === key);
    return {
      label: date.toLocaleDateString("en-US", { year: "numeric", month: "2-digit" }),
      count: matched.filter((row) => row.type === type || (type === "deposit" && ["manual_deposit", "pending"].includes(row.type))).length,
      amount: matched
        .filter((row) => type === "deposit"
          ? row.type === "deposit" || row.type === "manual_deposit"
          : row.type === type)
        .reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0) / 100,
      refunds: matched.filter((row) => row.type === "refund").reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0) / 100,
    };
  });
}

function makeWeeklyData(rows: ActivityRow[], weeks: number, type: "purchase" | "deposit") {
  const now = new Date();
  const startOfThisWeek = new Date(now);
  startOfThisWeek.setHours(0, 0, 0, 0);
  startOfThisWeek.setDate(startOfThisWeek.getDate() - ((startOfThisWeek.getDay() + 6) % 7));
  const starts = Array.from({ length: weeks }, (_, index) => {
    const start = new Date(startOfThisWeek);
    start.setDate(start.getDate() - (weeks - index - 1) * 7);
    return start;
  });
  return starts.map((start) => {
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    const matched = rows.filter((row) => parseTime(row.createdAt) >= start.getTime() && parseTime(row.createdAt) < end.getTime());
    return {
      label: `Week ${Math.ceil((start.getDate() + new Date(start.getFullYear(), start.getMonth(), 1).getDay()) / 7)}, ${start.getFullYear()}`,
      count: matched.filter((row) => row.type === type || (type === "deposit" && ["manual_deposit", "pending"].includes(row.type))).length,
      amount: matched
        .filter((row) => type !== "deposit" || row.type === "deposit" || row.type === "manual_deposit")
        .reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0) / 100,
    };
  });
}

function MetricCard({
  label, value, detail, icon: Icon, emphasis, tone = "blue",
}: {
  label: string; value: string; detail: string; icon: typeof Package; emphasis?: string; tone?: "blue" | "gold" | "orange";
}) {
  const coinClass = tone === "gold" ? "gui-badge-coin gui-badge-coin-gold" : tone === "orange" ? "gui-badge-coin gui-badge-coin-orange" : "gui-badge-coin";
  return (
    <article className="gui-panel p-4 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-display text-xs font-bold uppercase tracking-wide text-[#5c6672]">{label}</p>
          <p className={`mt-1.5 font-display text-2xl font-bold tabular-nums sm:text-3xl ${emphasis ?? "text-[#232931]"}`}>{value}</p>
          <p className="mt-1 whitespace-pre-line text-xs font-medium text-[#5c6672]">{detail}</p>
        </div>
        <span className={`${coinClass} h-10 w-10 shrink-0`}>
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
      </div>
    </article>
  );
}

function ChartCard({
  title, subtitle, data, countLabel, amountLabel, countColor = "#f05d30", amountColor = "#2ca6ea", showRefunds = false,
}: {
  title: string;
  subtitle: string;
  data: Array<{ label: string; count: number; amount: number; refunds?: number }>;
  countLabel: string;
  amountLabel: string;
  countColor?: string;
  amountColor?: string;
  showRefunds?: boolean;
}) {
  return (
    <article className="gui-panel overflow-hidden">
      <div className="border-b-[2.5px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-3">
        <h2 className="font-display text-base font-bold text-[#232931]">{title}</h2>
        <p className="text-xs font-semibold text-[#5c3d00]">{subtitle}</p>
      </div>
      <div className="p-4 sm:p-5">
        <div className="h-[240px] w-full sm:h-[270px]">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 8, right: 4, left: -15, bottom: 0 }}>
              <CartesianGrid stroke="#d4dbe3" strokeDasharray="4 4" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: "#232931", fontSize: 11, fontWeight: 600 }} axisLine={{ stroke: "#232931", strokeWidth: 2 }} tickLine={false} minTickGap={14} />
              <YAxis yAxisId="left" tick={{ fill: "#232931", fontSize: 11, fontWeight: 600 }} axisLine={false} tickLine={false} width={30} />
              <YAxis yAxisId="right" orientation="right" tick={{ fill: "#232931", fontSize: 11, fontWeight: 600 }} axisLine={false} tickLine={false} width={44} tickFormatter={(value) => `$${value}`} />
              <Tooltip
                contentStyle={{ background: "#fffdf5", border: "2.5px solid #232931", borderRadius: 10, color: "#232931", fontSize: 12, fontWeight: 700, boxShadow: "0 3px 0 #232931" }}
                labelStyle={{ color: "#232931", fontWeight: 800, marginBottom: 4 }}
                formatter={(value: number, name: string) => [
                  name === amountLabel || name === "Refunded" ? currency(Math.round(value * 100)) : value,
                  name,
                ]}
              />
              <Area yAxisId="right" type="monotone" dataKey="amount" name={amountLabel} stroke={amountColor} fill="#2ca6ea" fillOpacity={0.2} strokeWidth={2.5} />
              <Line yAxisId="left" type="monotone" dataKey="count" name={countLabel} stroke={countColor} strokeWidth={3} dot={false} activeDot={{ r: 5, stroke: "#232931", strokeWidth: 2 }} />
              {showRefunds && <Line yAxisId="right" type="monotone" dataKey="refunds" name="Refunded" stroke="#dc2626" strokeWidth={2} dot={false} />}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>
    </article>
  );
}

function StatusCard({ orders }: { orders: any[] }) {
  const completed = orders.filter((order) => ["fulfilled", "delivering", "replaced"].includes(order.status)).length;
  const refunded = orders.filter((order) => order.status === "refunded").length;
  const partial = orders.filter((order) => order.status === "partial").length;
  const rows = [
    { label: "Completed", count: completed, icon: CheckCircle2, color: "text-[#16a34a]" },
    { label: "Refunded", count: refunded, icon: CircleAlert, color: "text-[#f05d30]" },
    { label: "Partial", count: partial, icon: CircleAlert, color: "text-[#2ca6ea]" },
  ];
  return (
    <article className="gui-panel overflow-hidden">
      <div className="flex items-center gap-2 border-b-[2.5px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-3">
        <Package className="h-4 w-4 text-[#232931]" />
        <h2 className="font-display text-base font-bold text-[#232931]">Order Status</h2>
      </div>
      <div className="divide-y-2 divide-[#eef1f5] px-5 py-2">
        {rows.map(({ label, count, icon: Icon, color }) => (
          <div key={label} className="flex items-center justify-between py-2.5 text-sm font-semibold">
            <span className="flex items-center gap-2.5 text-[#232931]">
              <Icon className={`h-5 w-5 ${color}`} />
              {label}
            </span>
            <span className="gui-counter-blue min-w-[36px] px-2 py-0.5 text-xs">{count.toLocaleString()}</span>
          </div>
        ))}
      </div>
    </article>
  );
}

export default function HomePage() {
  const [tab, setTab] = useState<DashboardTab>("overview");
  const { user } = useAuth();
  const { data: pageSettings } = useQuery<{ pages?: Record<string, boolean> }>({
    queryKey: ["/api/settings/features"],
    staleTime: 30000,
  });
  const pageVisible = (key: string) => pageSettings?.pages?.[key] !== false;
  const { data: orders = [], isLoading: ordersLoading, isError: ordersError } = useOrders(Boolean(user));
  const { data: transactions = [], isLoading: transactionsLoading, isError: transactionsError } = useQuery<ActivityRow[]>({
    queryKey: ["/api/wallet/transactions"],
    enabled: !!user,
    refetchInterval: 30000,
  });
  const { data: deposits = [], isLoading: depositsLoading, isError: depositsError } = useQuery<DepositRow[]>({
    queryKey: ["/api/deposits"],
    enabled: !!user,
    refetchInterval: 30000,
  });
  const { data: purchasedCards = [], isLoading: cardsLoading, isError: cardsError } = useQuery<any[]>({
    queryKey: ["/api/user/cards"],
    enabled: !!user,
  });

  const purchaseOrders = useMemo(() => orders.filter((order: any) => !isDepositOrder(order)), [orders]);
  const purchases = useMemo(() => transactions.filter((row) => row.type === "purchase"), [transactions]);
  const creditedDeposits = useMemo(
    () => transactions.filter((row) => row.type === "deposit" || row.type === "manual_deposit"),
    [transactions],
  );
  const pendingDeposits = deposits.filter((deposit) => ["pending", "waiting_payment", "unpaid", "underpaid"].includes(deposit.status.toLowerCase()));
  const paidDepositTotal = creditedDeposits.reduce((sum, deposit) => sum + Math.abs(Number(deposit.amount) || 0), 0);
  const purchaseTotal = purchases.reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0);
  const refundTotal = transactions.filter((row) => row.type === "refund").reduce((sum, row) => sum + Math.abs(Number(row.amount) || 0), 0);
  const purchaseActivity: ActivityRow[] = purchases;
  const depositActivity: ActivityRow[] = [
    ...creditedDeposits,
    ...pendingDeposits.map((deposit) => ({ createdAt: deposit.createdAt, amount: deposit.amount, type: "pending" })),
  ];
  const dailyPurchases = useMemo(() => makeDailyData(purchaseActivity, 30, "purchase"), [purchaseActivity]);
  const dailyDeposits = useMemo(() => makeDailyData(depositActivity, 30, "deposit"), [depositActivity]);
  const monthlyPurchases = useMemo(() => makeMonthlyData(transactions, 4, "purchase"), [transactions]);
  const weeklyPurchases = useMemo(() => makeWeeklyData(purchaseActivity, 12, "purchase"), [purchaseActivity]);
  const monthlyDeposits = useMemo(() => makeMonthlyData(depositActivity, 6, "deposit"), [depositActivity]);
  const weeklyDeposits = useMemo(() => makeWeeklyData(depositActivity, 12, "deposit"), [depositActivity]);
  const pendingAmount = pendingDeposits.reduce((sum, deposit) => sum + Math.max(0, Number(deposit.amount) || 0), 0);
  const averageDeposit = creditedDeposits.length ? paidDepositTotal / creditedDeposits.length : 0;
  const largestDeposit = creditedDeposits.length ? Math.max(...creditedDeposits.map((deposit) => Math.abs(Number(deposit.amount) || 0))) : 0;

  const anyLoading = ordersLoading || transactionsLoading || depositsLoading || cardsLoading;
  const anyError = ordersError || transactionsError || depositsError || cardsError;
  const tabs: Array<{ id: DashboardTab; label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "purchases", label: "Purchases" },
    { id: "deposits", label: "Deposits" },
  ];

  return (
    <main className="mx-auto w-full max-w-[1200px] px-4 pb-12 pt-5 sm:px-6 sm:pt-7">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(320px,1fr)] lg:items-stretch">
        <Link
          href="/shop"
          aria-label="Order now"
          data-testid="home-hero-banner"
          className="gui-panel-gold flex flex-col justify-between p-6 transition-transform hover:-translate-y-0.5 sm:p-8"
        >
          <div>
            <span className="gui-counter-blue px-2.5 py-0.5 text-[11px] uppercase tracking-wider">FoxyCards Hub</span>
            <h1 className="mt-3 font-display text-3xl font-bold text-[#232931] sm:text-4xl">Welcome Back!</h1>
            <p className="mt-2 max-w-lg text-sm font-semibold text-[#5c3d00]">
              Browse inventory, track your orders, and manage deposits from one place.
            </p>
          </div>
          <div className="mt-6">
            <span className="gui-btn gui-btn-orange h-10 px-5 text-sm">
              Browse Shop <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
        </Link>

        <section className="gui-panel flex flex-col justify-center p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <p className="font-display text-xs font-bold uppercase tracking-wide text-[#5c6672]">Available Balance</p>
            <span className="gui-badge-coin gui-badge-coin-gold h-9 w-9">
              <Wallet className="h-4 w-4" aria-hidden="true" />
            </span>
          </div>
          <p className="mt-1 font-display text-4xl font-bold tabular-nums text-[#232931]">{currency(user?.balance ?? 0)}</p>
          <p className="mt-1 text-xs font-semibold text-[#5c6672]">Account overview · orders, deposits, and spend</p>
          {(pageVisible("deposit") || pageVisible("cards") || pageVisible("support")) && (
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              {pageVisible("deposit") && (
                <Link href="/deposit" className="gui-btn gui-btn-orange h-10 text-sm">
                  <Wallet className="h-4 w-4" />Deposit
                </Link>
              )}
              {pageVisible("cards") && (
                <Link href="/cards" className="gui-btn gui-btn-blue h-10 text-sm">
                  <CreditCard className="h-4 w-4" />Buy Cards
                </Link>
              )}
              {pageVisible("support") && (
                <Link href="/support" className="gui-btn gui-btn-yellow col-span-2 h-10 text-sm">
                  <MessageSquare className="h-4 w-4" />Support
                </Link>
              )}
            </div>
          )}
        </section>
      </div>

      <nav aria-label="Account dashboard sections" className="mt-5 flex flex-wrap gap-2">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`gui-btn h-10 flex-1 px-4 text-sm ${tab === id ? "gui-btn-orange" : "gui-btn-yellow"}`}
            aria-pressed={tab === id}
          >
            {label}
          </button>
        ))}
      </nav>

      {anyError && (
        <div className="gui-alert gui-alert-error mt-4">
          <CircleAlert className="h-5 w-5 shrink-0" />
          Some account statistics could not be loaded. Displayed totals may be incomplete.
        </div>
      )}
      {anyLoading && (
        <div className="mt-3 text-xs font-semibold text-white">Updating your account statistics…</div>
      )}

      {tab === "overview" && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <MetricCard label="Orders" value={purchaseOrders.length.toLocaleString()} detail={`${purchaseOrders.filter((order: any) => ["fulfilled", "delivering", "replaced"].includes(order.status)).length.toLocaleString()} completed`} icon={ShoppingBag} tone="blue" />
            <MetricCard label="Spent" value={currency(purchaseTotal)} detail={`${currency(refundTotal)} refunded`} icon={Activity} tone="orange" />
            <MetricCard label="Cards" value={purchasedCards.length.toLocaleString()} detail="Total purchased" icon={CreditCard} tone="gold" />
            <MetricCard label="Deposits" value={(creditedDeposits.length + pendingDeposits.length).toLocaleString()} detail={`${creditedDeposits.length} paid · ${pendingDeposits.length} pending`} icon={WalletCards} tone="blue" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <MetricCard label="Deposit Amount" value={currency(paidDepositTotal)} detail={`Avg ${currency(averageDeposit)}`} icon={Activity} tone="gold" />
            <StatusCard orders={purchaseOrders} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Daily purchases" subtitle="Last 30 days · purchases & amount" data={dailyPurchases} countLabel="Purchases" amountLabel="Amount ($)" />
            <ChartCard title="Daily deposits" subtitle="Last 30 days · deposits & paid amount" data={dailyDeposits} countLabel="Deposits" amountLabel="Amount ($)" />
          </div>
        </div>
      )}

      {tab === "purchases" && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <MetricCard label="Orders" value={purchaseOrders.length.toLocaleString()} detail={`All time ${purchaseOrders.length.toLocaleString()}`} icon={ShoppingBag} tone="blue" />
            <MetricCard label="Spent" value={currency(purchaseTotal)} detail={`All time ${currency(purchaseTotal)}`} icon={Activity} tone="gold" />
            <MetricCard label="Cards" value={purchasedCards.length.toLocaleString()} detail={`All time ${purchasedCards.length.toLocaleString()}`} icon={CreditCard} tone="blue" />
            <MetricCard label="Refunded" value={currency(refundTotal)} detail={`${purchaseOrders.filter((order: any) => order.status === "refunded").length} full`} icon={CircleAlert} emphasis="text-[#c93f18]" tone="orange" />
          </div>
          {pageVisible("orders") && (
            <Link href="/orders" className="gui-btn gui-btn-yellow h-10 w-full text-sm">
              View My Orders <ArrowUpRight className="h-4 w-4" />
            </Link>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Monthly purchases" subtitle="Amount, purchases, refunded" data={monthlyPurchases} countLabel="Purchases" amountLabel="Amount ($)" showRefunds />
            <ChartCard title="Weekly purchases" subtitle="Orders & amount by week" data={weeklyPurchases} countLabel="Orders" amountLabel="Amount ($)" />
          </div>
        </div>
      )}

      {tab === "deposits" && (
        <div className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <MetricCard label="Total" value={(creditedDeposits.length + pendingDeposits.length).toLocaleString()} detail="Paid and pending records" icon={WalletCards} tone="blue" />
            <MetricCard label="Paid" value={currency(paidDepositTotal)} detail={`${creditedDeposits.length} deposits`} icon={CheckCircle2} tone="gold" />
            <MetricCard label="Pending" value={currency(pendingAmount)} detail={`${pendingDeposits.length} pending`} icon={CircleAlert} tone="orange" />
            <MetricCard label="Average" value={currency(averageDeposit)} detail={`Largest ${currency(largestDeposit)}`} icon={Activity} tone="blue" />
          </div>
          {pageVisible("myDeposits") && (
            <Link href="/my-deposits" className="gui-btn gui-btn-yellow h-10 w-full text-sm">
              View My Deposits <ArrowUpRight className="h-4 w-4" />
            </Link>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Monthly deposits" subtitle="Total vs paid amount" data={monthlyDeposits} countLabel="Deposits" amountLabel="Paid amount ($)" />
            <ChartCard title="Weekly deposits" subtitle="Deposits & paid amount by week" data={weeklyDeposits} countLabel="Deposits" amountLabel="Paid amount ($)" />
          </div>
        </div>
      )}

      <footer className="mt-10 gui-panel-gold px-4 py-4 text-center">
        <div className="flex flex-wrap items-center justify-center gap-3 text-xs font-bold text-[#232931]">
          <Link href="/privacy" className="hover:underline">Privacy Policy</Link>
          <span>·</span>
          <Link href="/terms" className="hover:underline">Terms of Service</Link>
          <span>·</span>
          <a href="/api/health" className="hover:underline">Status</a>
        </div>
        <p className="mt-1 text-xs font-semibold text-[#5c3d00]">FoxyCards · All rights reserved</p>
      </footer>
    </main>
  );
}
