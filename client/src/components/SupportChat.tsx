import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Headset,
  Loader2,
  MessageSquarePlus,
  Package,
  RefreshCw,
  Send,
  ShieldCheck,
  Ticket as TicketIcon,
  UserRound,
  X,
} from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";

type SupportTicket = {
  id: number;
  userId: number;
  orderId: string;
  subject: string;
  description: string;
  imageUrl: string;
  status: "open" | "refunded" | "replaced" | "resolved" | string;
  adminMessage?: string | null;
  createdAt: string;
};

type OrderSummary = {
  id: number;
  orderId: string;
  totalPrice: number;
  createdAt: string;
  items?: { product?: { name?: string; category?: string } }[];
};

type TicketCategory = "general" | "card" | "log" | "payment";

const CATEGORY_OPTIONS: {
  id: TicketCategory;
  label: string;
  defaultSubject: string;
  placeholder: string;
}[] = [
  {
    id: "general",
    label: "General Support",
    defaultSubject: "General Account Inquiry",
    placeholder: "Describe how our support staff can help you today...",
  },
  {
    id: "card",
    label: "Card Order",
    defaultSubject: "Card Order Issue / Replacement",
    placeholder: "Provide details about the card order, decline code, or replacement request...",
  },
  {
    id: "log",
    label: "Log Order",
    defaultSubject: "Log Order Assistance",
    placeholder: "Describe the issue with the purchased log credentials or access...",
  },
  {
    id: "payment",
    label: "Deposit / Balance",
    defaultSubject: "Deposit & Balance Inquiry",
    placeholder: "Include your transaction hash (TXID), deposit amount, or payment details...",
  },
];

function statusStyle(status: string) {
  switch (status.toLowerCase()) {
    case "open":
      return {
        label: "Open",
        badgeClass: "border-amber-300 bg-amber-50 text-amber-800",
      };
    case "resolved":
      return {
        label: "Resolved",
        badgeClass: "border-green-300 bg-green-50 text-green-800",
      };
    case "refunded":
      return {
        label: "Refunded",
        badgeClass: "border-neutral-300 bg-neutral-100 text-neutral-800",
      };
    case "replaced":
      return {
        label: "Replaced",
        badgeClass: "border-neutral-300 bg-neutral-100 text-neutral-800",
      };
    default:
      return {
        label: status || "Open",
        badgeClass: "border-neutral-300 bg-neutral-100 text-neutral-700",
      };
  }
}

function formatShortTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export interface SupportChatProps {
  open: boolean;
  onClose: () => void;
}

export function SupportChat({ open, onClose }: SupportChatProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [view, setView] = useState<"list" | "compose" | "thread">("list");
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);

  const [category, setCategory] = useState<TicketCategory>("general");
  const [orderId, setOrderId] = useState<string>("GENERAL");
  const [subject, setSubject] = useState<string>("");
  const [description, setDescription] = useState<string>("");

  const {
    data: tickets = [],
    isLoading: ticketsLoading,
    refetch: refetchTickets,
    isFetching: ticketsFetching,
  } = useQuery<SupportTicket[]>({
    queryKey: ["/api/support"],
    enabled: Boolean(user && open),
    refetchInterval: open ? 15000 : false,
  });

  const { data: orders = [] } = useQuery<OrderSummary[]>({
    queryKey: ["/api/orders"],
    enabled: Boolean(user && open),
  });

  const sortedTickets = useMemo(
    () =>
      [...tickets].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    [tickets]
  );

  const selectedTicket = useMemo(
    () => sortedTickets.find((t) => t.id === selectedTicketId) ?? null,
    [sortedTickets, selectedTicketId]
  );

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const createTicketMutation = useMutation({
    mutationFn: async (payload: {
      orderId: string;
      subject: string;
      description: string;
      imageUrl: string;
    }) => {
      const res = await apiRequest("POST", "/api/support", payload);
      return (await res.json()) as SupportTicket;
    },
    onSuccess: (createdTicket) => {
      queryClient.setQueryData<SupportTicket[]>(["/api/support"], (old = []) => [
        createdTicket,
        ...old.filter((t) => t.id !== createdTicket.id),
      ]);
      void queryClient.invalidateQueries({ queryKey: ["/api/support"] });
      toast({
        title: "Ticket sent to Support Staff",
        description: `Ticket #${createdTicket.id} has been opened. Staff will reply here shortly.`,
      });
      setSubject("");
      setDescription("");
      setOrderId("GENERAL");
      setSelectedTicketId(createdTicket.id);
      setView("thread");
    },
    onError: (err: any) => {
      toast({
        title: "Unable to send ticket",
        description: err?.message || "Please check your message and try again.",
        variant: "destructive",
      });
    },
  });

  const handleCategoryChange = (nextCategory: TicketCategory) => {
    setCategory(nextCategory);
    const preset = CATEGORY_OPTIONS.find((item) => item.id === nextCategory);
    if (preset && (!subject.trim() || CATEGORY_OPTIONS.some((c) => c.defaultSubject === subject))) {
      setSubject(preset.defaultSubject);
    }
  };

  const handleStartNewTicket = (prefill?: {
    category?: TicketCategory;
    orderId?: string;
    subject?: string;
  }) => {
    const nextCat = prefill?.category ?? "general";
    const preset = CATEGORY_OPTIONS.find((item) => item.id === nextCat);
    setCategory(nextCat);
    setOrderId(prefill?.orderId ?? "GENERAL");
    setSubject(prefill?.subject ?? preset?.defaultSubject ?? "General Account Inquiry");
    setDescription("");
    setView("compose");
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedSubject =
      subject.trim() ||
      CATEGORY_OPTIONS.find((item) => item.id === category)?.defaultSubject ||
      "Support Request";
    const trimmedDescription = description.trim();

    if (!trimmedDescription) {
      toast({
        title: "Message required",
        description: "Please enter a message for our support staff.",
        variant: "destructive",
      });
      return;
    }

    createTicketMutation.mutate({
      orderId: orderId.trim() || "GENERAL",
      subject: trimmedSubject,
      description: trimmedDescription,
      imageUrl: "",
    });
  };

  if (!user) return null;

  const activeCategoryConfig =
    CATEGORY_OPTIONS.find((item) => item.id === category) ?? CATEGORY_OPTIONS[0];

  const openTicketCount = sortedTickets.filter(
    (t) => t.status.toLowerCase() === "open"
  ).length;

  return (
    <>
      <div
        className={`fixed inset-0 z-[80] bg-[#19202a]/50 transition-opacity duration-200 ${
          open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
        aria-hidden="true"
        onClick={onClose}
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Support Chat"
        aria-hidden={!open}
        data-testid="panel-support-chat"
        className={`fixed inset-y-0 right-0 z-[85] flex w-full max-w-md flex-col border-l-[3px] border-[#232931] bg-[#77889e] text-[#232931] transition-transform duration-200 ease-out ${
          open ? "translate-x-0" : "translate-x-full pointer-events-none"
        }`}
      >
        <div className="flex items-center justify-between border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {view !== "list" ? (
              <button
                type="button"
                onClick={() => setView("list")}
                className="gui-circle-btn h-9 w-9 shrink-0 bg-gradient-to-b from-[#60c6ff] to-[#2ca6ea] text-white"
                aria-label="Back to ticket list"
                data-testid="button-support-chat-back"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            ) : (
              <div className="gui-badge-coin h-9 w-9 shrink-0">
                <Headset className="h-4 w-4" />
              </div>
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate font-display text-base font-bold text-[#232931]">
                  {view === "compose"
                    ? "New Support Ticket"
                    : view === "thread" && selectedTicket
                    ? `Ticket #${selectedTicket.id}`
                    : "Support Staff Chat"}
                </h2>
              </div>
              <p className="truncate text-xs font-semibold text-[#5c3d00]">
                {view === "compose"
                  ? "Direct ticket to FoxyCards support staff"
                  : view === "thread" && selectedTicket
                  ? `Order Ref: ${selectedTicket.orderId}`
                  : "Send tickets directly to support staff"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void refetchTickets()}
              className="gui-circle-btn h-9 w-9 bg-gradient-to-b from-[#60c6ff] to-[#2ca6ea] text-white"
              aria-label="Refresh support tickets"
              title="Refresh tickets"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${ticketsFetching ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="gui-circle-btn h-9 w-9 bg-gradient-to-b from-[#ff7e52] to-[#f05d30] text-white"
              aria-label="Close support chat"
              data-testid="button-close-support-chat"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-b-[3px] border-[#232931] bg-[#66788e] p-2.5">
          <button
            type="button"
            onClick={() => setView("list")}
            data-testid="tab-support-tickets"
            className={`gui-btn h-9 text-xs ${
              view === "list" || view === "thread" ? "gui-btn-orange" : "gui-btn-yellow"
            }`}
          >
            <TicketIcon className="h-3.5 w-3.5" />
            <span>My Tickets ({sortedTickets.length})</span>
            {openTicketCount > 0 && (
              <span className="gui-counter-blue px-1.5 py-0.5 text-[10px]">
                {openTicketCount} open
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleStartNewTicket()}
            data-testid="tab-support-new-ticket"
            className={`gui-btn h-9 text-xs ${
              view === "compose" ? "gui-btn-orange" : "gui-btn-yellow"
            }`}
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>Send New Ticket</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto bg-[#77889e]">
          {view === "list" && (
            <div className="flex flex-col gap-3 p-4">
              <div className="gui-panel p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-xs font-bold uppercase tracking-wide text-[#232931]">
                      Need assistance?
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[#4b5563]">
                      Open a direct support ticket for orders, replacements, or balance inquiries.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleStartNewTicket()}
                    data-testid="button-start-new-ticket"
                    className="gui-btn gui-btn-orange h-8 shrink-0 px-3 text-xs"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    <span>New Ticket</span>
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-1.5">
                  {CATEGORY_OPTIONS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        handleStartNewTicket({
                          category: item.id,
                          subject: item.defaultSubject,
                        })
                      }
                      className="gui-btn gui-btn-yellow h-8 px-2.5 text-[11px]"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="font-display text-[11px] font-bold uppercase tracking-wide text-white">
                  Recent Support Tickets
                </span>
                <Link
                  href="/support"
                  onClick={onClose}
                  className="inline-flex items-center gap-1 text-xs font-bold text-[#ffdc66] hover:underline"
                >
                  <span>Full Support Center</span>
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>

              {ticketsLoading ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-white">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span className="text-xs font-semibold">Loading your tickets...</span>
                </div>
              ) : sortedTickets.length === 0 ? (
                <div className="gui-panel flex flex-col items-center justify-center px-5 py-10 text-center">
                  <div className="gui-badge-coin gui-badge-coin-gold h-11 w-11">
                    <TicketIcon className="h-5 w-5" />
                  </div>
                  <p className="mt-3 font-display text-base font-bold text-[#232931]">No support tickets yet</p>
                  <p className="mt-1 max-w-xs text-xs text-[#4b5563]">
                    Send a message to our support team above if you have any questions about an order or deposit.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleStartNewTicket()}
                    className="gui-btn gui-btn-orange mt-4 h-9 px-4 text-xs"
                  >
                    <MessageSquarePlus className="h-4 w-4" />
                    <span>Message Support Staff</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {sortedTickets.map((ticket) => {
                    const style = statusStyle(ticket.status);
                    const hasAdminReply = Boolean(ticket.adminMessage && ticket.adminMessage.trim());

                    return (
                      <button
                        key={ticket.id}
                        type="button"
                        onClick={() => {
                          setSelectedTicketId(ticket.id);
                          setView("thread");
                        }}
                        data-testid={`support-chat-ticket-${ticket.id}`}
                        className="gui-panel flex flex-col gap-2 p-3 text-left transition-transform hover:-translate-y-0.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-bold text-[#617389]">
                                #{ticket.id}
                              </span>
                              <h4 className="truncate text-xs font-extrabold text-[#232931]">
                                {ticket.subject}
                              </h4>
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-[#4b5563]">
                              {ticket.description}
                            </p>
                          </div>

                          <span
                            className={`inline-flex shrink-0 items-center rounded-md border-[2px] border-[#232931] px-1.5 py-0.5 text-[10px] font-bold ${style.badgeClass}`}
                          >
                            {style.label}
                          </span>
                        </div>

                        <div className="flex items-center justify-between border-t-2 border-dashed border-[#cbd5e1] pt-2 text-[11px] font-semibold text-[#617389]">
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Package className="h-3 w-3" />
                            {ticket.orderId}
                          </span>

                          <div className="flex items-center gap-2">
                            {hasAdminReply && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#15803d]">
                                <ShieldCheck className="h-3 w-3" />
                                Staff Replied
                              </span>
                            )}
                            <span>{formatShortTime(ticket.createdAt)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {view === "compose" && (
            <form onSubmit={handleSubmit} className="flex flex-col gap-4 p-4">
              <div>
                <label className="mb-1.5 block text-xs font-extrabold text-white">
                  Inquiry Topic
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {CATEGORY_OPTIONS.map((item) => {
                    const active = category === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleCategoryChange(item.id)}
                        className={`gui-btn h-9 px-2.5 text-xs ${
                          active ? "gui-btn-orange" : "gui-btn-yellow"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label
                  htmlFor="support-chat-order"
                  className="mb-1.5 block text-xs font-extrabold text-white"
                >
                  Related Order (Optional)
                </label>
                <select
                  id="support-chat-order"
                  value={orderId}
                  onChange={(e) => setOrderId(e.target.value)}
                  data-testid="select-support-chat-order"
                  className="gui-input h-10 w-full px-3 text-xs"
                >
                  <option value="GENERAL">General Inquiry (No specific order)</option>
                  {orders.map((order) => {
                    const firstItemName =
                      order.items?.[0]?.product?.name || `Order ${order.orderId}`;
                    const priceDollars = ((order.totalPrice || 0) / 100).toFixed(2);
                    return (
                      <option key={order.id} value={order.orderId}>
                        {order.orderId} — {firstItemName} (${priceDollars})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label
                  htmlFor="support-chat-subject"
                  className="mb-1.5 block text-xs font-extrabold text-white"
                >
                  Subject
                </label>
                <input
                  id="support-chat-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={activeCategoryConfig.defaultSubject}
                  data-testid="input-support-chat-subject"
                  className="gui-input h-10 w-full px-3 text-xs"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="support-chat-message"
                    className="text-xs font-extrabold text-white"
                  >
                    Message to Support Staff
                  </label>
                  <span className="text-[11px] font-semibold text-white/75">
                    Ctrl+Enter to send
                  </span>
                </div>
                <textarea
                  id="support-chat-message"
                  rows={6}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      handleSubmit(e);
                    }
                  }}
                  placeholder={activeCategoryConfig.placeholder}
                  data-testid="textarea-support-chat-message"
                  className="gui-input w-full resize-none p-3 text-xs leading-relaxed"
                />
              </div>

              <button
                type="submit"
                disabled={createTicketMutation.isPending}
                data-testid="button-submit-support-chat"
                className="gui-btn gui-btn-orange h-10 w-full px-4 text-xs"
              >
                {createTicketMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Sending Ticket...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    <span>Send Ticket to Support Staff</span>
                  </>
                )}
              </button>
            </form>
          )}

          {view === "thread" && selectedTicket && (
            <div className="flex flex-col gap-4 p-4">
              <div className="gui-panel p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-[#617389]">
                    Ticket #{selectedTicket.id}
                  </span>
                  {(() => {
                    const style = statusStyle(selectedTicket.status);
                    return (
                      <span
                        className={`inline-flex items-center rounded-md border-[2px] border-[#232931] px-1.5 py-0.5 text-[10px] font-bold ${style.badgeClass}`}
                      >
                        {style.label}
                      </span>
                    );
                  })()}
                </div>
                <h3 className="mt-1.5 text-sm font-extrabold text-[#232931]">
                  {selectedTicket.subject}
                </h3>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-[#617389]">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Package className="h-3.5 w-3.5" />
                    Ref: {selectedTicket.orderId}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    {formatShortTime(selectedTicket.createdAt)}
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-3">
                <div className="flex flex-col items-end">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-white/80">
                    <UserRound className="h-3 w-3" />
                    <span>{user.username || "You"}</span>
                    <span>·</span>
                    <span>{formatShortTime(selectedTicket.createdAt)}</span>
                  </div>
                  <div className="max-w-[90%] rounded-xl border-[2px] border-[#232931] bg-[#2ca6ea] px-3 py-2 text-xs font-semibold leading-relaxed text-white shadow-[0_2px_0_#232931]">
                    <p className="whitespace-pre-wrap break-words">
                      {selectedTicket.description}
                    </p>
                  </div>
                </div>

                <div className="flex flex-col items-start">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-white/80">
                    <Headset className="h-3 w-3" />
                    <span>Support Desk</span>
                  </div>
                  <div className="gui-panel max-w-[90%] px-3 py-2 text-xs font-medium leading-relaxed text-[#232931]">
                    Ticket #{selectedTicket.id} received and assigned to support staff. We review all order and account tickets in priority order.
                  </div>
                </div>

                {selectedTicket.adminMessage && selectedTicket.adminMessage.trim() ? (
                  <div className="flex flex-col items-start">
                    <div className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-[#ffdc66]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Support Staff Reply</span>
                    </div>
                    <div className="gui-alert gui-alert-success max-w-[92%] px-3 py-2.5 text-xs leading-relaxed">
                      <p className="whitespace-pre-wrap break-words">
                        {selectedTicket.adminMessage}
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="gui-alert gui-alert-info flex items-center gap-2.5 px-3 py-2.5 text-xs">
                    <Clock className="h-4 w-4 shrink-0" />
                    <span>
                      Awaiting staff response. You will see staff replies right here as soon as your ticket is updated.
                    </span>
                  </div>
                )}
              </div>

              <div className="mt-2 flex items-center gap-2 border-t-2 border-white/20 pt-3">
                <button
                  type="button"
                  onClick={() =>
                    handleStartNewTicket({
                      orderId: selectedTicket.orderId,
                      subject: `Re: Ticket #${selectedTicket.id} - ${selectedTicket.subject}`,
                    })
                  }
                  className="gui-btn gui-btn-orange h-9 flex-1 px-3 text-xs"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  <span>Send Follow-Up Ticket</span>
                </button>
                <Link
                  href="/support"
                  onClick={onClose}
                  className="gui-btn gui-btn-yellow h-9 px-3 text-xs"
                >
                  <span>Full View</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-4 py-2.5 text-[11px] font-bold text-[#232931]">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 text-[#16a34a]" />
            Direct support ticket channel
          </span>
          <Link
            href="/support/create"
            onClick={onClose}
            className="underline"
          >
            Attach screenshot →
          </Link>
        </div>
      </aside>
    </>
  );
}
