import { useState, useMemo, useEffect } from "react";
import { useOrders } from "@/hooks/use-orders";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useLocation, useSearch } from "wouter";
import {
  Download, FileSpreadsheet, Loader2, RefreshCw, Search, Package,
  CheckCircle2, Clock, AlertCircle, RotateCcw, Truck, XCircle, ArrowRightLeft
} from "lucide-react";
import { apiFetch, apiRequest, queryClient } from "@/lib/queryClient";
import { Link } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/date-utils";
import { formatOrdersToCsv, triggerCsvDownload } from "@/lib/order-csv";

type TabType = "all" | "cards" | "ach" | "logs";

function getTier(totalDepositsCents: number): { label: string; discount: string } {
  const dollars = totalDepositsCents / 100;
  if (dollars >= 500) return { label: "Gold", discount: "15% off" };
  if (dollars >= 200) return { label: "Silver", discount: "10% off" };
  if (dollars >= 50) return { label: "Bronze", discount: "5% off" };
  return { label: "Starter", discount: "0% off" };
}

function isAchOrder(order: any): boolean {
  return (order.orderId ?? "").startsWith("ACH-");
}

function isCardOrder(order: any): boolean {
  return (
    (order.orderId ?? "").startsWith("CARD-") ||
    (!isAchOrder(order) && (order.items ?? []).some((i: any) => i.itemType === "card" || i.cardId != null))
  );
}

function isLogOrder(order: any): boolean {
  return !isCardOrder(order) && !isAchOrder(order);
}

export function statusBadge(status: string) {
  const norm = (status || "").toLowerCase().trim();

  const statusConfig: Record<
    string,
    { label: string; style: string; icon: typeof CheckCircle2 }
  > = {
    fulfilled: { label: "FULFILLED", style: "border-[#232931] bg-[#f7be2b] text-[#232931]", icon: CheckCircle2 },
    delivering: { label: "DELIVERING", style: "border-[#232931] bg-[#2ca6ea] text-white", icon: Truck },
    pending: { label: "PENDING", style: "border-[#232931] bg-[#ffdc66] text-[#232931]", icon: Clock },
    waiting_payment: { label: "UNPAID", style: "border-[#232931] bg-[#ffdc66] text-[#232931]", icon: AlertCircle },
    unpaid: { label: "UNPAID", style: "border-[#232931] bg-[#ffdc66] text-[#232931]", icon: AlertCircle },
    refunded: { label: "REFUNDED", style: "border-[#232931] bg-[#2f3742] text-white", icon: RotateCcw },
    replaced: { label: "REPLACED", style: "border-[#232931] bg-[#2ca6ea] text-white", icon: ArrowRightLeft },
    cancelled: { label: "CANCELLED", style: "border-[#232931] bg-[#f05d30] text-white", icon: XCircle },
    canceled: { label: "CANCELLED", style: "border-[#232931] bg-[#f05d30] text-white", icon: XCircle },
  };

  const config = statusConfig[norm] ?? {
    label: (status || "—").toUpperCase(),
    style: "border-[#232931] bg-[#eef2f6] text-[#232931]",
    icon: Clock,
  };

  const Icon = config.icon;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md border-2 px-2 py-0.5 font-display text-[10px] font-bold tracking-wider ${config.style}`}
      data-testid={`badge-status-${norm}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{config.label}</span>
    </span>
  );
}

export default function OrdersPage() {
  const { data: orders, isLoading, isError, refetch, isRefetching } = useOrders();
  const { user } = useAuth();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const queryString = useSearch();
  const [tab, setTab] = useState<TabType>("all");
  const [search, setSearch] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  const exportOrders = async () => {
    setIsExporting(true);
    try {
      const response = await apiFetch("/api/orders/export");
      if (!response.ok) throw new Error("Unable to export orders.");

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `orders-${new Date().toISOString().slice(0, 10)}.txt`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast({ title: "Orders exported", description: "Your text file is downloading." });
    } catch (error) {
      toast({
        title: "Export failed",
        description: error instanceof Error ? error.message : "Unable to export orders.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const downloadOrdersCsv = async (targetOrders: any[]) => {
    setIsExportingCsv(true);
    try {
      const date = new Date().toISOString().slice(0, 10);
      const isFiltered = tab !== "all" || Boolean(search.trim());
      if (!isFiltered) {
        const response = await apiFetch("/api/orders/export?format=csv");
        if (response.ok) {
          const csvText = await response.text();
          triggerCsvDownload(csvText, `order-history-${date}.csv`);
          toast({
            title: "CSV downloaded",
            description: `Exported ${targetOrders.length} ${targetOrders.length === 1 ? "order" : "orders"} to CSV.`,
          });
          return;
        }
      }
      const csvContent = formatOrdersToCsv(targetOrders);
      triggerCsvDownload(csvContent, `order-history-${date}.csv`);
      toast({
        title: "CSV downloaded",
        description: `Exported ${targetOrders.length} ${targetOrders.length === 1 ? "order" : "orders"} to CSV.`,
      });
    } catch (error) {
      toast({
        title: "CSV export failed",
        description: error instanceof Error ? error.message : "Unable to download CSV file.",
        variant: "destructive",
      });
    } finally {
      setIsExportingCsv(false);
    }
  };

  useEffect(() => {
    const requestedTab = new URLSearchParams(queryString).get("tab");
    setTab(
      requestedTab === "cards" || requestedTab === "ach" || requestedTab === "logs"
        ? requestedTab
        : "all",
    );
  }, [queryString]);

  const createVouch = useMutation({
    mutationFn: async (orderId: number) => {
      const response = await apiRequest("POST", "/api/vouches/create-token", { orderId });
      return response.json() as Promise<{ telegramUrl: string }>;
    },
    onSuccess: (result) => {
      window.location.assign(result.telegramUrl);
    },
    onError: (error: Error) => {
      toast({
        title: "Vouch unavailable",
        description: error.message.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
    },
  });

  const { data: transactions } = useQuery<any[]>({
    queryKey: ["/api/wallet/transactions"],
    enabled: !!user,
  });

  const { data: features } = useQuery<any>({
    queryKey: ["/api/settings/features"],
    enabled: !!user,
  });

  const totalDepositsCents = useMemo(() => {
    if (!transactions) return 0;
    return transactions
      .filter((t: any) => t.type === "deposit" || t.type === "manual_deposit")
      .reduce((sum: number, t: any) => sum + Math.abs(t.amount), 0);
  }, [transactions]);

  const tier = getTier(totalDepositsCents);
  const allOrders = orders ?? [];
  const cardOrders = useMemo(() => allOrders.filter(isCardOrder), [allOrders]);
  const achOrders = useMemo(() => allOrders.filter(isAchOrder), [allOrders]);
  const logOrders = useMemo(() => allOrders.filter(isLogOrder), [allOrders]);
  const tabOrders = tab === "cards" ? cardOrders : tab === "ach" ? achOrders : tab === "logs" ? logOrders : allOrders;

  const filteredOrders = useMemo(() => {
    if (!search.trim()) return tabOrders;
    const q = search.toLowerCase();
    return tabOrders.filter((o: any) =>
      (o.orderId ?? "").toLowerCase().includes(q) ||
      (o.status ?? "").toLowerCase().includes(q)
    );
  }, [tabOrders, search]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-7 w-7 animate-spin text-white" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <div className="gui-alert gui-alert-error justify-center">Failed to load orders. Please refresh.</div>
      </div>
    );
  }

  const showCards = features?.checker === true || features?.cards === true;
  const showLogs = features?.logs === true;

  const tabs: { key: TabType; label: string; count: number; href?: string }[] = [
    { key: "all", label: "All", count: allOrders.length },
    ...(showCards ? [{ key: "cards" as TabType, label: "Cards", count: cardOrders.length, href: "/cards" }] : []),
    ...(achOrders.length > 0 ? [{ key: "ach" as TabType, label: "ACH", count: achOrders.length }] : []),
    ...(showLogs ? [{ key: "logs" as TabType, label: "Logs", count: logOrders.length, href: "/shop" }] : []),
  ];

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <span className="gui-counter-blue px-2.5 py-0.5 text-[11px] uppercase tracking-wider">Purchase History</span>
          <h1 className="gui-canvas-title mt-2 text-3xl font-bold">Your Orders</h1>
          <p className="gui-canvas-subtitle mt-1 text-sm font-medium">Track purchases, check delivery status, and revisit order details.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => refetch()}
            disabled={isRefetching}
            className="gui-btn gui-btn-blue h-9 px-3.5 text-xs"
            data-testid="btn-refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefetching ? "animate-spin" : ""}`} />
            {isRefetching ? "Refreshing" : "Refresh"}
          </button>
          <button
            onClick={() => downloadOrdersCsv(filteredOrders)}
            disabled={isExportingCsv}
            className="gui-download-btn"
            data-testid="btn-download-csv"
          >
            <span className="gui-download-btn-icon"><FileSpreadsheet className="h-3.5 w-3.5" /></span>
            <span>{isExportingCsv ? "Loading..." : "Download CSV"}</span>
          </button>
          <button
            onClick={exportOrders}
            disabled={isExporting}
            className="gui-download-btn"
            data-testid="btn-export-orders"
          >
            <span className="gui-download-btn-icon"><Download className="h-3.5 w-3.5" /></span>
            <span>{isExporting ? "Exporting..." : "Export TXT"}</span>
          </button>
          <a
            href="https://t.me/+uh_mmVGlIZFjM2Ux"
            target="_blank"
            rel="noopener noreferrer"
            className="gui-btn gui-btn-white h-9 px-3.5 text-xs"
            data-testid="btn-support"
          >
            Support
          </a>
        </div>
      </header>

      <section className="grid gap-3 sm:grid-cols-3" aria-label="Order account summary">
        <div className="gui-panel p-4">
          <p className="font-display text-xs font-bold uppercase text-[#5c6672]">Orders Found</p>
          <p className="mt-1 font-display text-3xl font-bold tabular-nums text-[#232931]">{allOrders.length}</p>
          <p className="mt-0.5 text-xs font-medium text-[#5c6672]">Across all categories</p>
        </div>
        <div className="gui-panel p-4">
          <p className="font-display text-xs font-bold uppercase text-[#5c6672]">Total Deposits</p>
          <p className="mt-1 font-display text-3xl font-bold tabular-nums text-[#232931]">${(totalDepositsCents / 100).toFixed(2)}</p>
          <p className="mt-0.5 text-xs font-medium text-[#5c6672]">Funds added to your account</p>
        </div>
        <div className="gui-panel-gold p-4">
          <p className="font-display text-xs font-bold uppercase text-[#5c3d00]">Member Tier</p>
          <p className="mt-1 font-display text-3xl font-bold text-[#232931]">{tier.label}</p>
          <p className="mt-0.5 text-xs font-semibold text-[#5c3d00]">{tier.discount} on eligible purchases</p>
        </div>
      </section>

      <section className="space-y-4" aria-label="Order list">
        <div className="gui-panel space-y-3 p-3.5">
          <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Filter orders">
            <div className="flex flex-wrap items-center gap-2">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  aria-pressed={tab === t.key}
                  className={`gui-btn h-9 px-3.5 text-xs ${tab === t.key ? "gui-btn-orange" : "gui-btn-yellow"}`}
                  data-testid={`tab-${t.key}`}
                >
                  <span>{t.label}</span>
                  <span className="gui-counter-blue text-[10px]">{t.count}</span>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {tabs.filter((t) => t.href).map((t) => (
                <Link key={`shop-${t.key}`} href={t.href!}>
                  <span className="gui-btn gui-btn-white h-9 cursor-pointer px-3 text-[11px]" data-testid={`link-shop-${t.key}`}>
                    Shop {t.label} →
                  </span>
                </Link>
              ))}
            </div>
          </nav>

          <div className="gui-search-wrap h-11">
            <input
              type="search"
              placeholder="Search by order ID or status"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="gui-search-input text-sm"
              data-testid="input-search-orders"
            />
            <span className="gui-search-icon-slot">
              <Search className="h-4 w-4" />
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 px-1 text-xs font-bold text-white">
          <span>{filteredOrders.length} results</span>
          <span className="hidden sm:inline">Select an order to view its details</span>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="gui-panel px-5 py-12 text-center">
            <div className="gui-badge-coin gui-badge-coin-gold mx-auto h-12 w-12">
              <Package className="h-6 w-6" />
            </div>
            <p className="mt-3 font-display text-lg font-bold text-[#232931]">{search ? "No matching orders" : "No orders in this category"}</p>
            <p className="mt-1 text-xs font-medium text-[#5c6672]">{search ? "Try another order ID or status." : "Your purchases will appear here."}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredOrders.map((order: any) => {
              const isCard = isCardOrder(order);
              const isFulfilled = order.status === "fulfilled" || order.status === "delivering" || order.status === "replaced";
              const vouchStatus = order.vouchStatus as "pending" | "approved" | "rejected" | null;
              const itemNames = (order.items ?? []).map((item: any) =>
                item.variant?.product?.name || item.variant?.name || (item.itemType === "card" ? "Card" : "Product"),
              );

              return (
                <article key={order.id} className="gui-panel overflow-hidden transition-transform hover:-translate-y-0.5">
                  <button
                    type="button"
                    onClick={() => setLocation(`/order/${order.orderId}`)}
                    className="block w-full p-4 text-left"
                    data-testid={`btn-order-${order.id}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-all font-mono text-xs font-bold text-[#232931]">#{order.orderId}</span>
                          <span className="gui-counter-blue px-1.5 py-0.5 text-[10px] uppercase">
                            {isCard ? "Card" : isAchOrder(order) ? "ACH" : "Log"}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs font-medium text-[#5c6672]">{order.items?.length ?? 0} {(order.items?.length ?? 0) === 1 ? "item" : "items"} · {formatDate(order.createdAt, undefined, "")}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        {statusBadge(order.status)}
                        <p className="mt-1.5 font-display text-lg font-bold tabular-nums text-[#232931]">${(order.total / 100).toFixed(2)}</p>
                      </div>
                    </div>
                    {itemNames.length > 0 && (
                      <div className="mt-3 border-t-2 border-[#eef1f5] pt-2.5">
                        <p className="font-display text-[10px] font-bold uppercase tracking-wider text-[#5c6672]">Purchased items</p>
                        <p className="mt-0.5 line-clamp-2 text-sm font-semibold text-[#232931]">{itemNames.join(" · ")}</p>
                      </div>
                    )}
                    <p className="mt-2.5 flex items-center justify-end gap-1 font-display text-xs font-bold text-[#f05d30]">View Order →</p>
                  </button>

                  {vouchStatus === "approved" ? (
                    <p className="border-t-2 border-[#232931] bg-[#ffdc66] px-4 py-2 text-xs font-bold text-[#232931]">Vouch submitted — $0.50 credit awarded</p>
                  ) : vouchStatus === "pending" ? (
                    <p className="border-t-2 border-[#232931] bg-[#ffe37a] px-4 py-2 text-xs font-bold text-[#232931]">Vouch under review</p>
                  ) : vouchStatus === "rejected" ? (
                    <p className="border-t-2 border-[#232931] bg-[#f05d30] px-4 py-2 text-xs font-bold text-white">Vouch rejected</p>
                  ) : isFulfilled ? (
                    <div className="border-t-2 border-[#eef1f5] bg-[#fffdf5] px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          const confirmed = window.confirm(
                            "Submit a vouch for this order? Send an image showing your genuine experience through our Telegram bot. Approved genuine vouches receive $0.50 in site credit.",
                          );
                          if (confirmed) createVouch.mutate(order.id);
                        }}
                        disabled={createVouch.isPending}
                        className="gui-btn gui-btn-yellow h-8 px-4 text-xs"
                        data-testid={`btn-submit-vouch-${order.id}`}
                      >
                        {createVouch.isPending ? "Generating secure link..." : "Submit a Vouch"}
                      </button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
