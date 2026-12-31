import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  Columns3,
  Info,
  LayoutGrid,
  Loader2,
  Search,
  ShoppingCart,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { Link, Redirect, useLocation } from "wouter";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { getAuthHeaders } from "@/lib/authToken";
import { useAuth } from "@/hooks/use-auth";
import {
  CardFiltersSheet,
  createEmptyCardFilters,
  type CardFilterKey,
  type CardFilters,
} from "@/components/cards/CardFiltersSheet";
import { CardDetailsDialog, type CardDetails } from "@/components/cards/CardDetailsDialog";
import {
  calculateShopRewardPoints,
  applyEarnedPointsToBalance,
} from "@/components/GameRewardsBar";

type CatalogCard = any;

const COLUMNS = [
  { id: "number", label: "Number", width: 140 },
  { id: "bin", label: "BIN", width: 80 },
  { id: "brand", label: "Brand", width: 90 },
  { id: "type", label: "Type", width: 90 },
  { id: "level", label: "Level", width: 110 },
  { id: "issuer", label: "Issuer", width: 150 },
  { id: "country", label: "Country", width: 105 },
  { id: "city", label: "City", width: 125 },
  { id: "state", label: "State", width: 80 },
  { id: "zip", label: "ZIP", width: 80 },
  { id: "base", label: "Base / Uploader", width: 190 },
  { id: "price", label: "PricePerCard", width: 110 },
] as const;

type ColumnId = (typeof COLUMNS)[number]["id"];

const DATA_FILTERS = ["email", "phone", "name", "address", "dob", "ssn", "ip", "userAgent"] as const;

function countryFlag(code: string): string {
  if (!code || code.length !== 2) return "";
  return String.fromCodePoint(...code.toUpperCase().split("").map((c) => 0x1f1e6 - 65 + c.charCodeAt(0)));
}

const countryDisplayNames =
  typeof Intl !== "undefined" && (Intl as any).DisplayNames
    ? new (Intl as any).DisplayNames(["en"], { type: "region" })
    : null;

function countryName(code: string): string {
  if (!code) return "";
  if (code.length !== 2) return code;
  try {
    return countryDisplayNames?.of(code.toUpperCase()) || code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

function extractBin(cardNumber: string): string {
  return (cardNumber ?? "").replace(/\D/g, "").substring(0, 6);
}

function extractZip(extras: string): string {
  if (!extras) return "";
  const tokens = extras.split(/[|\t:;,\s]+/).map((token) => token.trim()).filter(Boolean);
  for (const token of tokens) {
    const match = token.match(/^(\d{5})(?:-\d{4})?$/);
    if (match) {
      const number = Number.parseInt(match[1], 10);
      if (number >= 501 && number <= 99950 && !(number >= 1900 && number <= 2100)) return match[1];
    }
  }
  return "";
}

const US_STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY",
  "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND",
  "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY", "DC",
]);

function extractCity(extras: string): string {
  const parts = (extras ?? "").split(/[|\t]/);
  const stateIndex = parts.findIndex((part) => US_STATES.has(part.trim()));
  if (stateIndex < 1) return "";
  for (let index = stateIndex - 1; index >= 0; index--) {
    const city = parts[index].trim();
    if (city && city.length > 1 && !/^\d/.test(city) && !city.includes("@") && !city.includes(".")) {
      return city.length > 22 ? `${city.slice(0, 20)}…` : city;
    }
  }
  return "";
}

function extractState(extras: string): string {
  if (!extras) return "";
  const states = new Set([
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA",
    "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
    "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT",
    "VA", "WA", "WV", "WI", "WY", "DC",
  ]);
  const tokens = extras.split(/[|\t:;,]+/).map(token => token.trim().toUpperCase()).filter(Boolean);
  return tokens.find(token => states.has(token)) ?? "";
}

function hasBilling(extras: string): boolean {
  return (extras ?? "").split(/[|\t]/).length >= 5;
}
function hasFeature(card: CatalogCard, feature: string): boolean {
  if (card.features && typeof card.features[feature] === "boolean") {
    return Boolean(card.features[feature]);
  }
  const extras = String(card.extras ?? "");
  const tokens = extras.split(/[|\t]/).map((part: string) => part.trim()).filter(Boolean);
  switch (feature) {
    case "email": return /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(extras);
    case "phone": return /\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/.test(extras);
    case "name": return /\b[A-Z][a-z]{1,}\s+[A-Z][a-z]{1,}\b/.test(extras);
    case "address": return tokens.length >= 5;
    case "dob": return /\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:\d{2}|\d{4})\b/i.test(extras);
    case "ssn": return /\b\d{3}-?\d{2}-?\d{4}\b/.test(extras);
    case "ip": return /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(extras);
    case "userAgent": return /\b(?:Mozilla|Chrome|Safari|Firefox|Android|iPhone|Windows)\b/i.test(extras);
    default: return false;
  }
}

function getCardBin(card: CatalogCard): string {
  return String(card.bin || extractBin(card.cardNumber ?? card.maskedCard ?? ""));
}

function getCardCity(card: CatalogCard): string {
  return String(card.city ?? extractCity(card.extras ?? ""));
}

function getCardState(card: CatalogCard): string {
  return String(card.state ?? extractState(card.extras ?? ""));
}

function getCardZip(card: CatalogCard): string {
  return String(card.zip ?? extractZip(card.extras ?? ""));
}

function formatCardNumber(card: CatalogCard): string {
  const digits = String(card.maskedCard ?? card.cardNumber ?? "").replace(/\D/g, "");
  return `•••• ${digits.slice(-4) || "••••"}`;
}

function toCardDetails(card: CatalogCard): CardDetails {
  const countryCode = String(card.binData?.countryCode ?? "");
  return {
    id: card.id,
    maskedNumber: formatCardNumber(card),
    bin: getCardBin(card),
    city: getCardCity(card),
    state: getCardState(card),
    zip: getCardZip(card),
    brand: card.binData?.brand || card.binData?.scheme || "",
    type: card.binData?.type || "",
    level: card.binData?.level || card.level || "",
    issuer: card.binData?.bank || "",
    country: countryName(card.binData?.country || countryCode),
    base: card.baseName || "",
    price: Number(card.price) || 0,
    extras: String(card.extras ?? ""),
    features: card.features,
  };
}

function matchesAvailability(card: CatalogCard, key: string, value: string): boolean {
  if (!value) return true;
  const available = hasFeature(card, key);
  return value === "available" ? available : !available;
}

type SortOption = "default" | "price-asc" | "price-desc" | "network-asc" | "bank-asc";

const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: "default", label: "Default (Featured)" },
  { value: "price-asc", label: "Price: Low to High" },
  { value: "price-desc", label: "Price: High to Low" },
  { value: "network-asc", label: "Card Network (A–Z)" },
  { value: "bank-asc", label: "Issuing Bank (A–Z)" },
];

const QUICK_PRICE_RANGES: { label: string; min: string; max: string }[] = [
  { label: "Any Price", min: "", max: "" },
  { label: "Under $15", min: "", max: "15" },
  { label: "$15 – $30", min: "15", max: "30" },
  { label: "$30 – $50", min: "30", max: "50" },
  { label: "$50+", min: "50", max: "" },
];

const DEFAULT_NETWORKS = ["VISA", "MASTERCARD", "AMERICAN EXPRESS", "DISCOVER"];

export default function CardsPage() {
  const [search, setSearch] = useState("");
  const [selectedBase, setSelectedBase] = useState<number | null>(null);
  const [showBaseDropdown, setShowBaseDropdown] = useState(false);
  const [showFilterSortDropdown, setShowFilterSortDropdown] = useState(false);
  const [sortBy, setSortBy] = useState<SortOption>("default");
  const [viewMode, setViewMode] = useState<"grid" | "table">("grid");
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState<CardFilters>(createEmptyCardFilters);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<ColumnId[]>(COLUMNS.map((column) => column.id));
  const [details, setDetails] = useState<CardDetails | null>(null);
  const [purchasing, setPurchasing] = useState<{ current: number; total: number } | null>(null);
  const { toast } = useToast();
  const { user } = useAuth();
  const [, setLocation] = useLocation();

  const { data: features } = useQuery<{ cards: boolean }>({
    queryKey: ["/api/settings/features"],
    staleTime: 30000,
  });
  const { data: bases } = useQuery<any[]>({
    queryKey: ["/api/card-bases"],
    refetchInterval: 30000,
  });

  const { data: cards, isLoading, isError, refetch } = useQuery<CatalogCard[]>({
    queryKey: ["/api/cards", selectedBase],
    queryFn: async () => {
      const response = await fetch(
        selectedBase ? `/api/cards?baseId=${selectedBase}` : "/api/cards",
        { credentials: "include", headers: getAuthHeaders() },
      );
      if (!response.ok) throw new Error("Could not load cards");
      return response.json();
    },
    enabled: features?.cards !== false || user?.role === "admin",
    refetchInterval: 20000,
    retry: 1,
  });

  const filterOptions = useMemo(() => {
    const list = cards ?? [];
    const countryCodes = Array.from(new Set(list.map((card) => String(card.binData?.countryCode ?? "").toUpperCase()).filter(Boolean))).sort();
    const states = Array.from(new Set(list.map((card) => getCardState(card)).filter(Boolean))).sort();
    const dynamicBrands = Array.from(new Set(list.map((card) => String(card.binData?.brand || card.binData?.scheme || "").trim()).filter(Boolean)));
    const brandMap = new Map<string, string>();
    DEFAULT_NETWORKS.forEach((net) => brandMap.set(net.toUpperCase(), net));
    dynamicBrands.forEach((net) => brandMap.set(net.toUpperCase(), net));
    const brands = Array.from(brandMap.values()).sort((a, b) => a.localeCompare(b));
    const banks = Array.from(new Set(list.map((card) => String(card.binData?.bank ?? "").trim()).filter((bank) => bank && bank !== "Unknown"))).sort((a, b) => a.localeCompare(b));
    return {
      countries: countryCodes.map((code) => ({ value: code, label: countryName(code) })),
      states,
      brands,
      banks,
    };
  }, [cards]);

  const filteredCards = useMemo(() => {
    const list = cards ?? [];
    const q = search.trim().toLowerCase();
    const matching = list.filter((card) => {
      const bin = getCardBin(card);
      const brand = String(card.binData?.brand || card.binData?.scheme || "");
      const bank = String(card.binData?.bank ?? "");
      const countryCode = String(card.binData?.countryCode ?? "").toUpperCase();
      const zip = getCardZip(card);
      const state = getCardState(card);
      const price = Number(card.price ?? 0) / 100;
      const matchesSearch = !q || [bin, card.baseName, card.baseUploaderName, brand, card.binData?.type, bank, countryName(countryCode)]
        .some((value) => String(value ?? "").toLowerCase().includes(q));
      const matchesFields =
        (!filters.country || countryCode === filters.country) &&
        (!filters.state || state === filters.state) &&
        (!filters.zip || zip.startsWith(filters.zip.trim())) &&
        (!filters.bin || bin.includes(filters.bin.replace(/\D/g, ""))) &&
        (!filters.brand || brand.toLowerCase() === filters.brand.toLowerCase()) &&
        (!filters.bank || bank.toLowerCase().includes(filters.bank.toLowerCase())) &&
        (!filters.minPrice || price >= Number(filters.minPrice)) &&
        (!filters.maxPrice || price <= Number(filters.maxPrice)) &&
        DATA_FILTERS.every((key) => matchesAvailability(card, key, filters[key]));
      return matchesSearch && matchesFields;
    });

    if (sortBy === "default") return matching;

    return [...matching].sort((a, b) => {
      if (sortBy === "price-asc") {
        return Number(a.price ?? 0) - Number(b.price ?? 0);
      }
      if (sortBy === "price-desc") {
        return Number(b.price ?? 0) - Number(a.price ?? 0);
      }
      if (sortBy === "network-asc") {
        const brandA = String(a.binData?.brand || a.binData?.scheme || "");
        const brandB = String(b.binData?.brand || b.binData?.scheme || "");
        return brandA.localeCompare(brandB);
      }
      if (sortBy === "bank-asc") {
        const bankA = String(a.binData?.bank ?? "");
        const bankB = String(b.binData?.bank ?? "");
        return bankA.localeCompare(bankB);
      }
      return 0;
    });
  }, [cards, search, filters, sortBy]);

  const selectedCards = useMemo(
    () => (cards ?? []).filter((card) => selectedIds.has(card.id)),
    [cards, selectedIds],
  );
  const selectedTotal = selectedCards.reduce((sum, card) => sum + Number(card.price ?? 0), 0);
  const selectedPoints = selectedCards.reduce(
    (sum, card) => sum + calculateShopRewardPoints(1, Number(card.price ?? 0)),
    0,
  );
  const activeFilterCount = Object.values(filters).filter(Boolean).length;
  const activeQuickFilterSortCount =
    (sortBy !== "default" ? 1 : 0) +
    (filters.brand ? 1 : 0) +
    (filters.bank ? 1 : 0) +
    (filters.minPrice || filters.maxPrice ? 1 : 0);
  const allVisibleSelected = filteredCards.length > 0 && filteredCards.every((card) => selectedIds.has(card.id));

  useEffect(() => {
    if (!showFilters && !details && !showFilterSortDropdown && !showBaseDropdown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setShowFilters(false);
        setDetails(null);
        setShowFilterSortDropdown(false);
        setShowBaseDropdown(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showFilters, details, showFilterSortDropdown, showBaseDropdown]);

  const toggleSelection = (card: CatalogCard) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(card.id)) next.delete(card.id);
      else next.add(card.id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (allVisibleSelected) filteredCards.forEach((card) => next.delete(card.id));
      else filteredCards.forEach((card) => next.add(card.id));
      return next;
    });
  };

  const updateFilter = (key: CardFilterKey, value: string) => {
    setFilters((previous) => ({ ...previous, [key]: value }));
  };

  const purchaseSelected = async () => {
    if (!selectedCards.length || purchasing) return;
    setPurchasing({ current: 0, total: selectedCards.length });
    let successful = 0;
    let totalEarnedPoints = 0;
    let latestServerTokens: number | undefined;
    let latestWalletBalance: number | undefined;
    for (let index = 0; index < selectedCards.length; index++) {
      setPurchasing({ current: index + 1, total: selectedCards.length });
      const card = selectedCards[index];
      try {
        const response = await apiRequest("POST", `/api/cards/${card.id}/purchase`, {});
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          toast({ title: `Card ${index + 1} failed`, description: payload.message, variant: "destructive" });
        } else {
          successful++;
          const cardPts =
            typeof payload.earnedTokens === "number"
              ? payload.earnedTokens
              : calculateShopRewardPoints(1, Number(card.price ?? 0));
          totalEarnedPoints += cardPts;
          if (typeof payload.tokens === "number") {
            latestServerTokens = payload.tokens;
          }
          if (typeof payload.newBalance === "number") {
            latestWalletBalance = payload.newBalance;
          }
        }
      } catch {
        toast({ title: `Card ${index + 1} failed`, variant: "destructive" });
      }
    }
    queryClient.invalidateQueries({ queryKey: ["/api/cards"] });
    queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
    setSelectedIds(new Set());
    setPurchasing(null);
    if (successful) {
      const { totalTokens, addedTokens } = applyEarnedPointsToBalance({
        tokens: latestServerTokens,
        earnedTokens: totalEarnedPoints || successful * 1000,
        cardsAdded: successful,
        newWalletBalance: latestWalletBalance,
      });
      toast({
        title: `${successful} card${successful === 1 ? "" : "s"} purchased`,
        description: `+${addedTokens.toLocaleString()} Game Reward Points added! New balance: ${totalTokens.toLocaleString()} pts.`,
      });
      setLocation("/orders");
    }
  };

  const toggleColumn = (id: ColumnId) => {
    setVisibleColumns((previous) => {
      if (previous.includes(id)) return previous.length > 1 ? previous.filter((column) => column !== id) : previous;
      return [...previous, id];
    });
  };

  const getColumnValue = (card: CatalogCard, id: ColumnId) => {
    const countryCode = String(card.binData?.countryCode ?? "");
    switch (id) {
      case "number": return formatCardNumber(card);
      case "bin": return getCardBin(card) || "—";
      case "brand": return card.binData?.brand || card.binData?.scheme || "—";
      case "type": return card.binData?.type || "—";
      case "level": return card.binData?.level || card.level || "—";
      case "issuer": return card.binData?.bank || "—";
      case "country": return `${countryFlag(countryCode)} ${countryName(card.binData?.country || countryCode)}`.trim() || "—";
      case "city": return getCardCity(card) || "—";
      case "state": return getCardState(card) || "—";
      case "zip": return getCardZip(card) || "—";
      case "base": return card.baseName || "—";
      case "price": return `$${(Number(card.price ?? 0) / 100).toFixed(2)}`;
    }
  };

  if (features && features.cards === false && user?.role !== "admin") return <Redirect to="/" />;

  const visibleColumnDefinitions = COLUMNS.filter((column) => visibleColumns.includes(column.id));
  const cardTableMinWidth =
    48 + 128 + visibleColumnDefinitions.reduce((width, column) => width + column.width, 0);

  return (
    <main className="mx-auto w-full max-w-[1280px] px-4 pb-12 sm:px-6">
      <section className="pb-4 pt-4 sm:pt-7">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h1 className="gui-canvas-title text-2xl sm:text-3xl">Buy Cards</h1>
            <p className="gui-canvas-subtitle mt-1.5 text-sm sm:mt-2 sm:text-base">
              Purchase cards from available bases and earn <span className="font-bold text-[#ffdc66]">+1,000 Reward Points</span> per card
            </p>
          </div>
          <Link
            href="/games/rewards"
            className="gui-btn gui-btn-yellow self-start px-3.5 py-2.5 text-xs leading-snug sm:px-4"
            data-testid="link-cards-reward-points"
          >
            <span>+1,000 Reward Points / Card · View Rewards →</span>
          </Link>
        </div>
      </section>

      <section className="space-y-3 pb-4">
        <div className="gui-search-wrap w-full">
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search cards, base name, BIN, brand..."
            className="gui-search-input h-12 text-sm sm:text-base"
            data-testid="input-search"
          />
          <span className="gui-search-icon-slot" aria-hidden="true">
            <Search className="h-5 w-5" />
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Base Selector Dropdown */}
          <div className="relative min-w-[180px] flex-1">
            <button
              type="button"
              onClick={() => {
                setShowBaseDropdown((open) => !open);
                setShowFilterSortDropdown(false);
              }}
              className="gui-btn gui-btn-white flex h-12 w-full items-center justify-between px-3.5 text-left text-sm min-[380px]:px-4 sm:text-base"
              data-testid="btn-base-dropdown"
            >
              <span className="truncate font-bold text-[#232931]">
                {selectedBase === null
                  ? `All Bases${bases ? ` (${bases.reduce((sum: number, base: any) => sum + (base.count ?? 0), 0)})` : ""}`
                  : (bases ?? []).find((base: any) => base.id === selectedBase)?.name ?? "Selected base"}
              </span>
              <ChevronDown className={`ml-2 h-4 w-4 shrink-0 text-[#4a5664] transition-transform ${showBaseDropdown ? "rotate-180" : ""}`} />
            </button>
            {showBaseDropdown && (
              <div className="gui-panel absolute left-0 right-0 top-full z-40 mt-2 max-h-72 overflow-y-auto p-1.5">
                <button
                  type="button"
                  onClick={() => { setSelectedBase(null); setShowBaseDropdown(false); }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-bold transition-colors ${
                    selectedBase === null ? "bg-[#f05d30] text-white" : "text-[#232931] hover:bg-[#fff4d4]"
                  }`}
                >
                  <span>All Bases</span>
                  {selectedBase === null && <Check className="h-4 w-4" />}
                </button>
                {(bases ?? []).map((base: any) => (
                  <button
                    key={base.id}
                    type="button"
                    onClick={() => { setSelectedBase(base.id); setShowBaseDropdown(false); }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-bold transition-colors ${
                      selectedBase === base.id ? "bg-[#f05d30] text-white" : "text-[#232931] hover:bg-[#fff4d4]"
                    }`}
                  >
                    <span className="truncate">{base.name} ({base.count ?? 0} cards)</span>
                    {selectedBase === base.id && <Check className="h-4 w-4 shrink-0" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Dynamic Filter & Sort Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowFilterSortDropdown((open) => !open);
                setShowBaseDropdown(false);
              }}
              aria-expanded={showFilterSortDropdown}
              data-testid="btn-filter-sort-dropdown"
              className={`gui-btn h-12 gap-2 px-3.5 text-sm sm:px-4 ${
                activeQuickFilterSortCount > 0 || showFilterSortDropdown
                  ? "gui-btn-orange"
                  : "gui-btn-yellow"
              }`}
            >
              <ArrowUpDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Filter &amp; Sort</span>
              {activeQuickFilterSortCount > 0 && (
                <span className="gui-counter-blue px-1.5 text-xs">
                  {activeQuickFilterSortCount}
                </span>
              )}
              <ChevronDown
                className={`h-4 w-4 shrink-0 transition-transform ${
                  showFilterSortDropdown ? "rotate-180" : ""
                }`}
              />
            </button>

            {showFilterSortDropdown && (
              <div
                data-testid="dropdown-filter-sort"
                className="gui-panel absolute right-0 top-full z-50 mt-2 w-[min(92vw,380px)] overflow-hidden"
              >
                <div className="gui-panel-gold flex items-center justify-between rounded-none border-x-0 border-t-0 border-b-[2.5px] border-[#232931] px-4 py-3 shadow-none">
                  <div>
                    <h3 className="font-display text-base font-bold text-[#232931]">Filter &amp; Sort Cards</h3>
                    <p className="text-[11px] font-semibold text-[#54400a]">
                      Filter by price, card network, and issuing bank
                    </p>
                  </div>
                  {activeQuickFilterSortCount > 0 && (
                    <button
                      type="button"
                      data-testid="btn-reset-filter-sort"
                      onClick={() => {
                        setSortBy("default");
                        updateFilter("brand", "");
                        updateFilter("bank", "");
                        updateFilter("minPrice", "");
                        updateFilter("maxPrice", "");
                      }}
                      className="gui-btn gui-btn-white px-2.5 py-1 text-xs"
                    >
                      Reset
                    </button>
                  )}
                </div>

                <div className="space-y-4 p-4">
                  {/* Sort Order */}
                  <div>
                    <label
                      htmlFor="select-cards-sort"
                      className="mb-1.5 block text-xs font-extrabold uppercase tracking-wider text-[#4a5664]"
                    >
                      Sort By
                    </label>
                    <select
                      id="select-cards-sort"
                      data-testid="select-cards-sort"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="gui-input h-10 w-full px-3 text-xs font-bold"
                    >
                      {SORT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Card Network */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="select-filter-network"
                        className="text-xs font-extrabold uppercase tracking-wider text-[#4a5664]"
                      >
                        Card Network
                      </label>
                      {filters.brand && (
                        <button
                          type="button"
                          onClick={() => updateFilter("brand", "")}
                          className="text-[11px] font-bold text-[#c8431b] hover:underline"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateFilter("brand", "")}
                        className={`gui-btn px-2.5 py-1 text-xs ${
                          !filters.brand ? "gui-btn-blue" : "gui-btn-white"
                        }`}
                      >
                        All
                      </button>
                      {filterOptions.brands.slice(0, 6).map((network) => {
                        const active = filters.brand.toLowerCase() === network.toLowerCase();
                        return (
                          <button
                            key={network}
                            type="button"
                            onClick={() => updateFilter("brand", active ? "" : network)}
                            className={`gui-btn px-2.5 py-1 text-xs ${
                              active ? "gui-btn-blue" : "gui-btn-white"
                            }`}
                          >
                            {network}
                          </button>
                        );
                      })}
                    </div>
                    <select
                      id="select-filter-network"
                      data-testid="select-filter-network"
                      value={filters.brand}
                      onChange={(e) => updateFilter("brand", e.target.value)}
                      className="gui-input h-10 w-full px-3 text-xs font-bold"
                    >
                      <option value="">All Card Networks</option>
                      {filterOptions.brands.map((brand) => (
                        <option key={brand} value={brand}>
                          {brand}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Issuing Bank */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="select-filter-bank"
                        className="text-xs font-extrabold uppercase tracking-wider text-[#4a5664]"
                      >
                        Issuing Bank
                      </label>
                      {filters.bank && (
                        <button
                          type="button"
                          onClick={() => updateFilter("bank", "")}
                          className="text-[11px] font-bold text-[#c8431b] hover:underline"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <select
                      id="select-filter-bank"
                      data-testid="select-filter-bank"
                      value={filterOptions.banks.includes(filters.bank) ? filters.bank : ""}
                      onChange={(e) => updateFilter("bank", e.target.value)}
                      className="gui-input h-10 w-full px-3 text-xs font-bold"
                    >
                      <option value="">
                        All Issuing Banks ({filterOptions.banks.length})
                      </option>
                      {filterOptions.banks.map((bank) => (
                        <option key={bank} value={bank}>
                          {bank}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={filters.bank}
                      onChange={(e) => updateFilter("bank", e.target.value)}
                      placeholder="Or type bank name (e.g. Chase, Wells Fargo, Citi)..."
                      data-testid="input-filter-bank"
                      className="gui-input mt-2 h-9 w-full px-3 text-xs font-semibold"
                    />
                  </div>

                  {/* Price Filter */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-xs font-extrabold uppercase tracking-wider text-[#4a5664]">
                        Price Range ($)
                      </span>
                      {(filters.minPrice || filters.maxPrice) && (
                        <button
                          type="button"
                          onClick={() => {
                            updateFilter("minPrice", "");
                            updateFilter("maxPrice", "");
                          }}
                          className="text-[11px] font-bold text-[#c8431b] hover:underline"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {QUICK_PRICE_RANGES.map((range) => {
                        const active =
                          filters.minPrice === range.min && filters.maxPrice === range.max;
                        return (
                          <button
                            key={range.label}
                            type="button"
                            onClick={() => {
                              updateFilter("minPrice", range.min);
                              updateFilter("maxPrice", range.max);
                            }}
                            className={`gui-btn px-2.5 py-1 text-xs ${
                              active ? "gui-btn-blue" : "gui-btn-white"
                            }`}
                          >
                            {range.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={filters.minPrice}
                        onChange={(e) => updateFilter("minPrice", e.target.value)}
                        placeholder="Min $"
                        aria-label="Minimum price"
                        data-testid="input-filter-min-price"
                        className="gui-input h-9 w-full px-3 text-xs font-bold"
                      />
                      <span className="text-xs font-bold text-[#4a5664]">to</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={filters.maxPrice}
                        onChange={(e) => updateFilter("maxPrice", e.target.value)}
                        placeholder="Max $"
                        aria-label="Maximum price"
                        data-testid="input-filter-max-price"
                        className="gui-input h-9 w-full px-3 text-xs font-bold"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t-[2.5px] border-[#232931] bg-[#fff8e6] px-4 py-3">
                  <button
                    type="button"
                    onClick={() => {
                      setShowFilterSortDropdown(false);
                      setShowFilters(true);
                    }}
                    className="gui-btn gui-btn-white h-10 gap-1.5 px-3 text-xs"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>All Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="btn-apply-filter-sort"
                    onClick={() => setShowFilterSortDropdown(false)}
                    className="gui-btn gui-btn-orange h-10 flex-1 px-4 text-xs"
                  >
                    Show {filteredCards.length} Cards
                  </button>
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowFilters(true)}
            className={`gui-btn h-12 gap-2 px-3 text-sm sm:px-4 ${
              activeFilterCount ? "gui-btn-blue" : "gui-btn-white"
            }`}
            data-testid="btn-toggle-filters"
          >
            <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
          </button>

          {/* Grid / Table View Mode Toggle on Desktop */}
          <div className="hidden items-center gap-1 rounded-xl border-[2.5px] border-[#232931] bg-[#fff4d4] p-1 shadow-[0_3px_0_#232931] md:inline-flex">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              data-testid="btn-view-grid"
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-extrabold transition-colors ${
                viewMode === "grid"
                  ? "border-[2px] border-[#232931] bg-[#f05d30] text-white shadow-[0_2px_0_#232931]"
                  : "text-[#232931] hover:bg-[#ffdc66]/60"
              }`}
              title="Grid view"
            >
              <LayoutGrid className="h-4 w-4" />
              <span>Grid</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              data-testid="btn-view-table"
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-extrabold transition-colors ${
                viewMode === "table"
                  ? "border-[2px] border-[#232931] bg-[#f05d30] text-white shadow-[0_2px_0_#232931]"
                  : "text-[#232931] hover:bg-[#ffdc66]/60"
              }`}
              title="Table view"
            >
              <Table2 className="h-4 w-4" />
              <span>Table</span>
            </button>
          </div>
        </div>

        {/* Active Filter & Sort Pills */}
        {(sortBy !== "default" || filters.brand || filters.bank || filters.minPrice || filters.maxPrice) && (
          <div className="flex flex-wrap items-center gap-2 pt-1" data-testid="active-filter-sort-pills">
            {sortBy !== "default" && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border-[2px] border-[#232931] bg-[#2ca6ea] px-2.5 py-1 text-xs font-extrabold text-white shadow-[0_2px_0_#232931]">
                <span>Sort: {SORT_OPTIONS.find((s) => s.value === sortBy)?.label}</span>
                <button
                  type="button"
                  onClick={() => setSortBy("default")}
                  aria-label="Clear sort"
                  className="hover:text-[#ffdc66]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
            {filters.brand && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border-[2px] border-[#232931] bg-[#ffdc66] px-2.5 py-1 text-xs font-extrabold text-[#232931] shadow-[0_2px_0_#232931]">
                <span>Network: {filters.brand}</span>
                <button
                  type="button"
                  onClick={() => updateFilter("brand", "")}
                  aria-label="Clear network filter"
                  className="hover:text-[#c8431b]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
            {filters.bank && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border-[2px] border-[#232931] bg-[#ffdc66] px-2.5 py-1 text-xs font-extrabold text-[#232931] shadow-[0_2px_0_#232931]">
                <span>Bank: {filters.bank}</span>
                <button
                  type="button"
                  onClick={() => updateFilter("bank", "")}
                  aria-label="Clear bank filter"
                  className="hover:text-[#c8431b]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
            {(filters.minPrice || filters.maxPrice) && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border-[2px] border-[#232931] bg-[#ffdc66] px-2.5 py-1 text-xs font-extrabold text-[#232931] shadow-[0_2px_0_#232931]">
                <span>
                  Price: {filters.minPrice ? `$${filters.minPrice}` : "$0"} –{" "}
                  {filters.maxPrice ? `$${filters.maxPrice}` : "Any"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    updateFilter("minPrice", "");
                    updateFilter("maxPrice", "");
                  }}
                  aria-label="Clear price filter"
                  className="hover:text-[#c8431b]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
          </div>
        )}
      </section>

      <section className="sticky top-[56px] z-30 space-y-3 border-b-[2.5px] border-[#232931] bg-[#77889e]/95 pb-3 pt-2 backdrop-blur sm:space-y-4 sm:pb-4">
        <button
          type="button"
          onClick={purchaseSelected}
          disabled={selectedCards.length === 0 || !!purchasing}
          className="gui-btn gui-btn-orange flex min-h-12 w-full flex-wrap items-center justify-center gap-x-2.5 gap-y-1 px-3 py-2 text-sm tabular-nums disabled:cursor-not-allowed disabled:opacity-60 min-[380px]:text-base sm:text-lg"
          data-testid="btn-add-selected"
        >
          <span className="inline-flex items-center gap-2">
            {purchasing ? <Loader2 className="h-5 w-5 animate-spin" /> : <ShoppingCart className="h-5 w-5" />}
            <span>{purchasing ? `Purchasing ${purchasing.current}/${purchasing.total}…` : `Buy Selected (${selectedCards.length})`}</span>
          </span>
          {selectedCards.length > 0 && (
            <span className="rounded-md border-[2px] border-[#232931] bg-[#ffdc66] px-2 py-0.5 text-xs font-extrabold text-[#232931] min-[380px]:text-sm">
              ${(selectedTotal / 100).toFixed(2)} · +{selectedPoints.toLocaleString()} Pts
            </span>
          )}
        </button>

        {viewMode === "table" && (
          <div className="relative hidden md:block">
            <p className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-white/90 drop-shadow-[0_1px_0_#232931]">Column Visibility</p>
            <button
              type="button"
              onClick={() => setColumnsOpen((open) => !open)}
              className="gui-btn gui-btn-yellow flex h-11 w-full items-center justify-center gap-3 text-sm sm:text-base"
              aria-expanded={columnsOpen}
            >
              <Columns3 className="h-4 w-4" aria-hidden="true" />
              Columns
              <ChevronDown className={`h-4 w-4 transition-transform ${columnsOpen ? "rotate-180" : ""}`} />
            </button>
            {columnsOpen && (
              <div className="gui-panel absolute right-0 top-full z-50 mt-2 max-h-[65vh] w-64 overflow-y-auto p-2">
                {COLUMNS.map((column) => (
                  <label key={column.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-bold text-[#232931] hover:bg-[#fff4d4]">
                    <input
                      type="checkbox"
                      checked={visibleColumns.includes(column.id)}
                      onChange={() => toggleColumn(column.id)}
                      className="h-4 w-4 accent-[#2ca6ea]"
                    />
                    {column.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <section
        className={`mt-4 space-y-3.5 ${viewMode === "table" ? "md:hidden" : ""}`}
        aria-label="Available cards"
      >
        <div className="flex items-center justify-between px-0.5">
          <p className="inline-flex items-center gap-2 text-xs font-extrabold text-white drop-shadow-[0_1px_0_#232931] tabular-nums">
            <span className="gui-counter-blue">{filteredCards.length}</span>
            <span>cards available</span>
          </p>
          <button
            type="button"
            onClick={toggleAllVisible}
            disabled={filteredCards.length === 0}
            className="gui-btn gui-btn-white min-h-9 px-3 text-xs disabled:opacity-50"
            data-testid="btn-select-visible-mobile"
          >
            {allVisibleSelected ? "Clear visible" : "Select visible"}
          </button>
        </div>
        {isError ? (
          <div className="gui-alert gui-alert-error flex items-center justify-between px-4 py-3 text-sm">
            <span>Cards could not be loaded.</span>
            <button type="button" onClick={() => void refetch()} className="gui-btn gui-btn-white px-3 py-1 text-xs">Try again</button>
          </div>
        ) : isLoading ? (
          <div className="gui-panel flex justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-[#2ca6ea]" />
          </div>
        ) : filteredCards.length === 0 ? (
          <div className="gui-panel px-4 py-12 text-center text-sm font-bold text-[#4a5664]">
            No cards match these filters.
          </div>
        ) : (
          <div
            data-testid="cards-grid"
            className="grid grid-cols-1 gap-3.5 min-[380px]:gap-4 min-[560px]:grid-cols-2 lg:grid-cols-3"
          >
            {filteredCards.map((card) => {
              const selected = selectedIds.has(card.id);
              const countryCode = String(card.binData?.countryCode ?? "");
              const brand = card.binData?.brand || card.binData?.scheme || "";
              const issuer = card.binData?.bank || "";
              const cardType = card.binData?.type || "";
              const level = card.binData?.level || card.level || "";
              const baseName = card.baseName || "";
              return (
                <article
                  key={card.id}
                  data-testid={`card-mobile-${card.id}`}
                  className={`flex h-full flex-col justify-between p-3.5 transition-transform duration-200 hover:-translate-y-0.5 min-[380px]:p-4 ${
                    selected ? "gui-panel-gold" : "gui-panel"
                  }`}
                >
                  <div className={`flex aspect-[1.586/1] flex-col justify-between rounded-xl border-[2.5px] border-[#232931] p-3.5 shadow-[inset_0_2px_0_rgba(255,255,255,0.45)] min-[380px]:p-4 ${
                    selected
                      ? "bg-gradient-to-br from-[#60c6ff] via-[#2ca6ea] to-[#1d85c4] text-white"
                      : "bg-gradient-to-br from-[#fffdf7] via-[#fff4d4] to-[#ffe6a3] text-[#232931]"
                  }`}>
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => toggleSelection(card)}
                          aria-label={`Select card ending ${formatCardNumber(card).slice(-4)}`}
                          className="mt-0.5 h-5 w-5 shrink-0 accent-[#f05d30]"
                          data-testid={`checkbox-card-mobile-${card.id}`}
                        />
                        <div className="min-w-0">
                          <span className="block truncate font-display text-base font-bold">{brand || "Bank card"}</span>
                          {(cardType || level) && (
                            <p className={`mt-0.5 truncate text-[11px] font-bold ${selected ? "text-white/85" : "text-[#5c4a12]"}`}>
                              {[cardType, level].filter(Boolean).join(" · ")}
                            </p>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-lg border-[2px] border-[#232931] bg-[#ffdc66] px-2.5 py-1 font-display text-sm font-bold text-[#232931] shadow-[0_2px_0_#232931] tabular-nums min-[380px]:text-base">
                        ${(Number(card.price ?? 0) / 100).toFixed(2)}
                      </span>
                    </div>

                    <div className="my-auto py-1">
                      <p className={`font-mono text-base font-bold tracking-wider tabular-nums min-[380px]:text-lg ${selected ? "text-white" : "text-[#1778ad]"}`}>
                        {formatCardNumber(card)}
                      </p>
                    </div>

                    <dl className={`grid grid-cols-2 gap-x-3 gap-y-2 border-t-[2px] pt-2.5 ${selected ? "border-white/35" : "border-[#232931]/20"}`}>
                      <div className="min-w-0">
                        <dt className={`text-[10px] font-extrabold uppercase tracking-wide ${selected ? "text-white/75" : "text-[#6b5617]"}`}>BIN</dt>
                        <dd className="mt-0.5 truncate font-mono text-xs font-bold tabular-nums">{getCardBin(card) || "—"}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className={`text-[10px] font-extrabold uppercase tracking-wide ${selected ? "text-white/75" : "text-[#6b5617]"}`}>Issuer</dt>
                        <dd className="mt-0.5 truncate text-xs font-bold">{issuer || "—"}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className={`text-[10px] font-extrabold uppercase tracking-wide ${selected ? "text-white/75" : "text-[#6b5617]"}`}>Country</dt>
                        <dd className="mt-0.5 truncate text-xs font-bold">
                          {countryFlag(countryCode)} {countryName(card.binData?.country || countryCode) || "—"}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className={`text-[10px] font-extrabold uppercase tracking-wide ${selected ? "text-white/75" : "text-[#6b5617]"}`}>Base</dt>
                        <dd className="mt-0.5 truncate text-xs font-bold">{baseName || "—"}</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setDetails(toCardDetails(card))}
                      aria-label="View card details"
                      className="gui-btn gui-btn-white flex min-h-11 flex-1 items-center justify-center gap-2 px-3 text-xs min-[380px]:text-sm"
                      data-testid={`btn-card-details-mobile-${card.id}`}
                    >
                      <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Details</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleSelection(card)}
                      aria-label={selected ? "Remove from selection" : "Add to selection"}
                      aria-pressed={selected}
                      className={`gui-btn flex min-h-11 flex-1 items-center justify-center gap-2 px-3 text-xs min-[380px]:text-sm ${
                        selected ? "gui-btn-blue" : "gui-btn-orange"
                      }`}
                      data-testid={`btn-select-card-mobile-${card.id}`}
                    >
                      <ShoppingCart className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{selected ? "Selected" : "Select"}</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <div className={`gui-panel mt-4 hidden overflow-x-auto ${viewMode === "table" ? "md:block" : ""}`}>
        {isError ? (
          <div className="gui-alert gui-alert-error m-4 flex items-center justify-between px-5 py-4 text-sm">
            <span>Cards could not be loaded.</span>
            <button type="button" onClick={() => void refetch()} className="gui-btn gui-btn-white px-3 py-1.5 text-xs">Try again</button>
          </div>
        ) : isLoading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-[#2ca6ea]" /></div>
        ) : filteredCards.length === 0 ? (
          <div className="px-5 py-16 text-center text-sm font-bold text-[#4a5664]">No cards match these filters.</div>
        ) : (
          <table className="w-full table-fixed border-collapse text-sm" style={{ minWidth: `${cardTableMinWidth}px` }}>
            <colgroup>
              <col style={{ width: "48px" }} />
              {visibleColumnDefinitions.map((column) => (
                <col key={column.id} style={{ width: `${column.width}px` }} />
              ))}
              <col style={{ width: "128px" }} />
            </colgroup>
            <thead>
              <tr className="border-b-[2.5px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] text-[#232931]">
                <th className="w-12 px-3 py-3.5 text-left">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                    aria-label="Select all visible cards"
                    className="h-4 w-4 accent-[#f05d30]"
                    data-testid="checkbox-all"
                  />
                </th>
                {visibleColumnDefinitions.map((column) => (
                  <th key={column.id} className="whitespace-nowrap px-4 py-3.5 text-left font-display font-bold">{column.label}</th>
                ))}
                <th className="whitespace-nowrap px-3 py-3.5 text-right font-display font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredCards.map((card) => (
                <tr
                  key={card.id}
                  className={`border-b border-[#232931]/15 transition-colors ${selectedIds.has(card.id) ? "bg-[#fff4d4]" : "bg-white hover:bg-[#fffaf0]"}`}
                  data-testid={`card-row-${card.id}`}
                >
                  <td className="px-3 py-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(card.id)}
                      onChange={() => toggleSelection(card)}
                      aria-label={`Select card ending ${formatCardNumber(card).slice(-4)}`}
                      className="h-4 w-4 accent-[#f05d30]"
                      data-testid={`checkbox-card-${card.id}`}
                    />
                  </td>
                  {visibleColumnDefinitions.map((column) => {
                    const value = getColumnValue(card, column.id);
                    return (
                      <td key={column.id} className="overflow-hidden px-3 py-3.5 font-semibold text-[#232931]">
                        {column.id === "base" ? (
                          <div className="min-w-0">
                            <span title={String(value)} className="block truncate text-[#232931]">
                              {value}
                            </span>
                            <span className="block truncate text-[10px] font-semibold text-[#64748b]">
                              {card.baseUploaderType === "seller"
                                ? `Uploaded by ${card.baseUploaderName || "Seller"}`
                                : card.baseUploaderType === "admin"
                                  ? `Uploaded by ${card.baseUploaderName || "Admin"}`
                                  : "Uploader unavailable"}
                            </span>
                          </div>
                        ) : (
                          <span
                            title={String(value)}
                            className={`block truncate ${column.id === "number" || column.id === "bin" ? "font-mono font-bold text-[#1778ad]" : column.id === "price" ? "font-display font-bold text-[#c8431b]" : ""}`}
                          >
                            {value}
                          </span>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2.5">
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setDetails(toCardDetails(card))}
                        aria-label="View card details"
                        className="gui-circle-btn h-10 w-10 bg-white text-[#232931]"
                      >
                        <Info className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSelection(card)}
                        aria-label={selectedIds.has(card.id) ? "Remove from selection" : "Add to selection"}
                        className={`gui-circle-btn h-10 w-10 ${
                          selectedIds.has(card.id)
                            ? "bg-[#2ca6ea] text-white"
                            : "bg-[#f05d30] text-white"
                        }`}
                      >
                        <ShoppingCart className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
{/* 
function CardTableRow({ card, inCart, onToggleCart }: { card: any; inCart: boolean; onToggleCart: (c: any) => void }) {
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  const bin = extractBin(card.cardNumber);
  const zip = extractZip(card.extras ?? "");
  const state = extractState(card.extras ?? "");
  const flag = countryFlag(card.binData?.countryCode ?? "");
  const countryCode = card.binData?.countryCode ?? "";
  const ccCountry = countryName(countryCode) || card.country || "Unknown";
  const cardType = formatType(card.binData);
  const bank = formatBank(card.binData);
  const brand = card.binData?.brand || "—";

  const purchaseMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/cards/${card.id}/purchase`, {});
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.message || "Purchase failed"); }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/cards"] });
      queryClient.invalidateQueries({ queryKey: ["/api/user"] });
      queryClient.invalidateQueries({ queryKey: ["/api/orders"] });
      toast({ title: "Purchase complete", description: "Card delivered to your orders" });
      setLocation("/orders");
    },
    onError: (e: Error) => toast({ title: "Purchase failed", description: e.message, variant: "destructive" }),
  });

  return (
    <tr
      className={`border-b border-white/[0.06] transition-colors ${inCart ? "bg-primary/[0.04]" : "hover:bg-white/[0.02]"}`}
      data-testid={`card-row-${card.id}`}
    >
      <td className="px-2.5 py-2">
        <input
          type="checkbox"
          checked={inCart}
          onChange={() => onToggleCart(card)}
          className="w-3.5 h-3.5 rounded border-white/15 cursor-pointer accent-red-500"
          data-testid={`checkbox-card-${card.id}`}
        />
      </td>
      <td className="px-2.5 py-2">
        <span className="font-bold font-mono text-xs text-white">{bin || "—"}</span>
      </td>
       <td className="px-2.5 py-2 max-w-[110px]">
         <span className="text-[10px] text-white/60 truncate block">{brand}</span>
      </td>
      <td className="px-2.5 py-2">
        <span className="text-[11px] font-mono text-white/55">{cardType || "—"}</span>
      </td>
       <td className="px-2.5 py-2 max-w-[140px]">
        <span className="text-[11px] text-white/55 truncate block">{bank || "—"}</span>
      </td>
       <td className="px-2.5 py-2">
         <span className="text-[11px] font-mono text-white/55">{state || "—"}</span>
       </td>
      <td className="px-2.5 py-2">
        <span className="text-[11px] font-mono text-white/55">{zip || "—"}</span>
      </td>
      <td className="px-2.5 py-2">
         <span className="text-base leading-none" title={ccCountry}>{flag || countryCode || "—"}</span>
       </td>
       <td className="px-2.5 py-2 max-w-[110px]">
         <span className="text-[10px] text-white/50 truncate block">{card.baseName || "—"}</span>
       </td>
       <td className="px-2.5 py-2">
         <span className="text-[11px] font-mono font-bold text-white/65">{card.hrPercent ?? 80}%</span>
       </td>
       <td className="px-2.5 py-2">
         <span className={card.baseRefundable ? "text-green-400 text-lg leading-none" : "text-white/25"} title={card.baseRefundable ? "Refundable" : "Not refundable"}>
           {card.baseRefundable ? "✓" : "—"}
         </span>
      </td>
      <td className="px-2.5 py-2 text-right">
        <span className="font-bold text-xs text-white">${(card.price / 100).toFixed(2)}</span>
      </td>
      <td className="px-2.5 py-2 text-right">
        <button
          onClick={() => purchaseMutation.mutate()}
          disabled={purchaseMutation.isPending}
          className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.06] text-white/50 transition-colors disabled:opacity-50"
          data-testid={`btn-buy-card-${card.id}`}
        >
          {purchaseMutation.isPending
            ? <Loader2 className="h-3 w-3 animate-spin" />
            : <ShoppingCart className="h-3 w-3" />
          }
        </button>
      </td>
    </tr>
*/}
      {showFilters && (
        <CardFiltersSheet
          filters={filters}
          options={filterOptions}
          resultCount={filteredCards.length}
          activeFilterCount={activeFilterCount}
          onChange={updateFilter}
          onClear={() => setFilters(createEmptyCardFilters())}
          onClose={() => setShowFilters(false)}
        />
      )}
      {details && (
        <CardDetailsDialog
          card={details}
          selected={selectedIds.has(details.id)}
          onClose={() => setDetails(null)}
          onToggleSelection={() => {
            const card = (cards ?? []).find((item) => item.id === details.id);
            if (card) toggleSelection(card);
          }}
        />
      )}
    </main>
  );
}
