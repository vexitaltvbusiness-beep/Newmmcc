import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  AlertCircle,
  ArrowLeft,
  Bot,
  ChevronDown,
  Loader2,
  Package,
  Plus,
  Send,
  ShieldCheck,
  TicketCheck,
  UserRound,
} from "lucide-react";
import { formatDate, formatTime } from "@/lib/date-utils";

type Ticket = {
  id: number;
  orderId: string;
  subject: string;
  description: string;
  imageUrl: string;
  status: "open" | "refunded" | "replaced" | "resolved";
  adminMessage: string | null;
  createdAt: string;
};

type SupportOrder = {
  id: number;
  orderId: string;
  total?: number;
  items?: Array<{ name?: string; productName?: string }>;
};

type View = "list" | "create" | "detail";

function statusLabel(status: Ticket["status"]) {
  return {
    open: "Open",
    refunded: "Refunded",
    replaced: "Replaced",
    resolved: "Resolved",
  }[status] ?? status;
}

function StatusBadge({ status }: { status: Ticket["status"] }) {
  const classes = {
    open: "bg-[#e0f2fe] text-[#0369a1] border-[#232931]",
    refunded: "bg-[#fef3c7] text-[#b45309] border-[#232931]",
    replaced: "bg-[#ede9fe] text-[#6d28d9] border-[#232931]",
    resolved: "bg-[#dcfce7] text-[#15803d] border-[#232931]",
  };

  return (
    <span className={`inline-flex items-center rounded-md border-2 px-2.5 py-0.5 text-xs font-bold shadow-[0_2px_0_#232931] ${classes[status] ?? classes.resolved}`}>
      {statusLabel(status)}
    </span>
  );
}

function SelectField({
  label,
  required = false,
  value,
  onChange,
  children,
  disabled = false,
  placeholder,
}: {
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && (
        <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">
          {label}{required && <span className="text-[#f05d30]"> *</span>}
        </span>
      )}
      <span className="relative block">
        <select
          value={value}
          onChange={e => onChange(e.target.value)}
          disabled={disabled}
          className="gui-input appearance-none w-full h-11 px-4 pr-10 text-sm disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {placeholder && <option value="">{placeholder}</option>}
          {children}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#232931]" />
      </span>
    </label>
  );
}

function PageHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="space-y-1">
      <h1 className="gui-canvas-title text-3xl sm:text-4xl">{title}</h1>
      <p className="gui-canvas-subtitle text-sm sm:text-base">{description}</p>
    </div>
  );
}

function Footer() {
  return (
    <div className="border-t-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] py-5 px-4 text-center space-y-2 mt-10">
      <div className="flex items-center justify-center gap-5 text-xs font-extrabold text-[#232931] tracking-widest uppercase">
        <a
          href="https://t.me/+vjdwpaHo_oVlMDNh"
          aria-label="Join FoxyCards on Telegram"
          data-testid="support-telegram-link"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center h-7 w-7 rounded-full border-2 border-[#232931] bg-[#2ca6ea] shadow-[0_2px_0_#232931]"
        >
          <Send className="h-3.5 w-3.5 text-white fill-white" />
        </a>
        <span>TOS</span>
        <span>FAQs</span>
      </div>
      <p className="text-xs font-bold text-[#232931]/80">© 2026 FoxyCards. All rights reserved</p>
    </div>
  );
}

export default function SupportPage({ initialView = "list" }: { initialView?: "list" | "create" }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [view, setView] = useState<View>(initialView);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [ticketType, setTicketType] = useState("Card Order");
  const [orderId, setOrderId] = useState("");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");

  const { data: tickets, isLoading: ticketsLoading } = useQuery<Ticket[]>({
    queryKey: ["/api/support"],
    staleTime: 30000,
  });

  const { data: orders } = useQuery<SupportOrder[]>({
    queryKey: ["/api/orders"],
    staleTime: 30000,
  });

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!orderId.trim()) throw new Error("Please select an order");
      if (!subject.trim()) throw new Error("Please enter a subject");
      if (!description.trim()) throw new Error("Please describe the issue");

      const res = await apiRequest("POST", "/api/support", {
        orderId: orderId.trim(),
        subject: subject.trim(),
        description: description.trim(),
        imageUrl: "",
      });
      return res.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/support"] });
      toast({ title: "Ticket created", description: "Our team will review it shortly." });
      setTicketType("Card Order");
      setOrderId("");
      setSubject("");
      setDescription("");
      setView("list");
    },
    onError: (error: any) => toast({ title: "Unable to create ticket", description: error.message, variant: "destructive" }),
  });

  const filteredTickets = useMemo(
    () => (tickets ?? []).filter(ticket => statusFilter === "all" || ticket.status === statusFilter),
    [tickets, statusFilter],
  );

  const selectedOrder = orders?.find(order => order.orderId === selectedTicket?.orderId);

  function openTicket(ticket: Ticket) {
    setSelectedTicket(ticket);
    setView("detail");
  }

  function resetToList() {
    setSelectedTicket(null);
    setView("list");
  }

  return (
    <div className="min-h-screen flex flex-col">
      <main className="flex-1 max-w-2xl mx-auto w-full px-4 py-7 sm:py-10">
        {view === "list" && (
          <div className="space-y-5">
            <PageHeading title="My Support Tickets" description="View and track all your support tickets" />

            <button
              onClick={() => setView("create")}
              className="gui-btn gui-btn-orange w-full h-12 text-base gap-2"
              data-testid="button-create-ticket"
            >
              <Plus className="h-5 w-5" />
              Create Ticket
            </button>

            <section className="gui-panel overflow-hidden">
              <div className="flex items-center justify-between border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-4">
                <div>
                  <h2 className="font-display text-xl font-bold text-[#232931]">Tickets</h2>
                  <p className="text-xs font-bold text-[#232931]/75">
                    {tickets?.length ?? 0} {(tickets?.length ?? 0) === 1 ? "ticket" : "tickets"} total
                  </p>
                </div>
                <span className="gui-counter-blue">{tickets?.length ?? 0}</span>
              </div>

              <div className="p-5 sm:p-6 space-y-5">
                <SelectField
                  label=""
                  value={statusFilter}
                  onChange={setStatusFilter}
                  placeholder="All Status"
                >
                  <option value="open">Open</option>
                  <option value="refunded">Refunded</option>
                  <option value="replaced">Replaced</option>
                  <option value="resolved">Resolved</option>
                </SelectField>

                {ticketsLoading ? (
                  <div className="flex justify-center py-12">
                    <Loader2 className="h-7 w-7 animate-spin text-[#2ca6ea]" />
                  </div>
                ) : filteredTickets.length === 0 ? (
                  <div className="py-12 text-center space-y-3">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border-[3px] border-[#232931] bg-[#ffdc66] shadow-[0_3px_0_#232931]">
                      <TicketCheck className="h-7 w-7 text-[#232931]" />
                    </div>
                    <p className="text-sm font-bold text-[#617389]">You don't have any tickets yet</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <div className="min-w-[480px]">
                      <div className="grid grid-cols-[1.2fr_0.8fr_1.2fr] gap-4 border-b-2 border-[#232931] px-3 pb-2.5 text-xs font-extrabold uppercase tracking-wide text-[#232931]">
                        <span>Subject</span>
                        <span>Type</span>
                        <span>Purchase</span>
                      </div>
                      <div className="divide-y-2 divide-dashed divide-[#cbd5e1]">
                        {filteredTickets.map(ticket => (
                          <button
                            key={ticket.id}
                            onClick={() => openTicket(ticket)}
                            className="grid grid-cols-[1.2fr_0.8fr_1.2fr] gap-4 items-center w-full px-3 py-3.5 text-left hover:bg-[#fff8d6] transition-colors rounded-lg"
                            data-testid={`ticket-row-${ticket.id}`}
                          >
                            <span className="font-bold text-[#232931] truncate">{ticket.subject}</span>
                            <span className="inline-flex w-fit rounded-md border-2 border-[#232931] bg-[#e0f2fe] px-2.5 py-0.5 text-xs font-bold text-[#0369a1]">Order</span>
                            <span className="flex items-center gap-2 min-w-0 text-sm font-mono font-semibold text-[#4b5563] truncate">
                              <Package className="h-4 w-4 shrink-0 text-[#617389]" />
                              {ticket.orderId}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {view === "create" && (
          <div className="space-y-5">
            <PageHeading title="Create Support Ticket" description="Create a new support ticket for your order" />

            <div className="flex items-center gap-3">
              <button
                onClick={resetToList}
                className="gui-circle-btn gui-btn-yellow h-10 w-10 shrink-0"
                aria-label="Back to tickets"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <p className="text-sm font-bold text-white drop-shadow-[0_1px_0_#232931]">
                Need help with an order or log purchase? Create a support ticket and we'll assist you.
              </p>
            </div>

            <div className="gui-alert gui-alert-warning px-4 py-4 flex items-start gap-3">
              <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
              <p className="text-sm font-semibold leading-relaxed">
                <strong>Important:</strong> You can only create 5 tickets in 24 hours. If you abuse this system, you will be banned immediately.
              </p>
            </div>

            <section className="gui-panel overflow-hidden">
              <div className="border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b] px-5 py-4">
                <h2 className="font-display text-xl font-bold text-[#232931]">Ticket Information</h2>
                <p className="text-xs font-bold text-[#232931]/75">
                  Provide details about the issue you're experiencing with your purchase.
                </p>
              </div>

              <div className="p-5 sm:p-6 space-y-5">
                <SelectField
                  label="Ticket Type"
                  required
                  value={ticketType}
                  onChange={setTicketType}
                >
                  <option value="Card Order">Card Order</option>
                  <option value="Log Purchase">Log Purchase</option>
                  <option value="Payment">Payment</option>
                  <option value="Other">Other</option>
                </SelectField>

                <SelectField
                  label="Select Order"
                  required
                  value={orderId}
                  onChange={setOrderId}
                  placeholder="Select an order"
                  disabled={!orders?.length}
                >
                  {(orders ?? []).map(order => (
                    <option key={order.orderId} value={order.orderId}>{order.orderId}</option>
                  ))}
                </SelectField>

                <label className="block space-y-1.5">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Subject <span className="text-[#f05d30]">*</span></span>
                  <input
                    value={subject}
                    maxLength={200}
                    onChange={e => setSubject(e.target.value)}
                    placeholder="e.g., Card not working"
                    className="gui-input w-full h-11 px-4 text-sm"
                    data-testid="input-ticket-subject"
                  />
                  <span className="block text-xs font-semibold text-[#617389]">{subject.length}/200 characters</span>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-extrabold uppercase tracking-wide text-[#232931]">Message <span className="text-[#f05d30]">*</span></span>
                  <textarea
                    value={description}
                    maxLength={2000}
                    onChange={e => setDescription(e.target.value)}
                    placeholder="Describe the issue you're experiencing in detail..."
                    rows={4}
                    className="gui-input w-full px-4 py-3 text-sm resize-none"
                    data-testid="input-ticket-message"
                  />
                  <span className="block text-xs font-semibold text-[#617389]">
                    Provide as much detail as possible to help us assist you quickly.
                  </span>
                </label>

                <div className="grid grid-cols-2 gap-3 pt-2">
                  <button
                    onClick={resetToList}
                    className="gui-btn gui-btn-yellow h-11 text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => submitMutation.mutate()}
                    disabled={submitMutation.isPending}
                    className="gui-btn gui-btn-orange h-11 text-sm disabled:opacity-50 gap-2"
                    data-testid="button-submit-ticket"
                  >
                    {submitMutation.isPending ? <><Loader2 className="h-4 w-4 animate-spin" /> Creating...</> : "Create Ticket"}
                  </button>
                </div>
              </div>
            </section>
          </div>
        )}

        {view === "detail" && selectedTicket && (
          <div className="space-y-5">
            <PageHeading title="Ticket Details" description="View ticket details" />

            <div className="flex items-start gap-3">
              <button
                onClick={resetToList}
                className="gui-circle-btn gui-btn-yellow h-10 w-10 mt-1 shrink-0"
                aria-label="Back to tickets"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <div className="min-w-0">
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white drop-shadow-[0_2px_0_#232931] break-words">{selectedTicket.subject}</h2>
                <div className="mt-2 flex items-center gap-3">
                  <StatusBadge status={selectedTicket.status} />
                  <span className="text-sm font-mono font-bold text-white/90">#{selectedTicket.id}</span>
                </div>
              </div>
            </div>

            <section className="gui-panel overflow-hidden">
              <div className="px-5 py-4 sm:px-6 border-b-[3px] border-[#232931] bg-gradient-to-b from-[#ffdc66] to-[#f7be2b]">
                <h2 className="font-display text-xl font-bold text-[#232931]">Conversation</h2>
                <p className="text-xs font-bold text-[#232931]/75">
                  {selectedTicket.adminMessage ? "3 messages" : "2 messages"}
                </p>
              </div>

              <div className="space-y-6 px-5 py-6 sm:px-6 bg-[#f8fafc]">
                <div className="flex justify-center">
                  <span className="rounded-full border-2 border-[#232931] bg-white px-4 py-1 text-xs font-bold text-[#232931] shadow-[0_2px_0_#232931]">
                    {formatDate(selectedTicket.createdAt, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                  </span>
                </div>

                <div className="flex items-start gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-[2.5px] border-[#232931] bg-[#2ca6ea] text-white shadow-[0_2px_0_#232931]">
                    <UserRound className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-xs font-bold text-[#617389]">
                      <strong className="text-[#232931]">You</strong>
                      <span className="ml-2">{formatTime(selectedTicket.createdAt)}</span>
                    </p>
                    <div className="rounded-2xl rounded-tl-sm border-[2.5px] border-[#232931] bg-[#2ca6ea] px-4 py-3 text-sm font-semibold leading-relaxed text-white shadow-[0_3px_0_#232931]">
                      {selectedTicket.description}
                    </div>
                  </div>
                </div>

                <div className="flex items-start justify-end gap-3">
                  <div className="min-w-0 max-w-[85%] space-y-1.5 text-right">
                    <p className="text-xs font-bold text-[#617389]">
                      <span className="mr-2">{formatTime(selectedTicket.createdAt)}</span>
                      <strong className="text-[#232931]">System</strong>
                    </p>
                    <div className="gui-panel rounded-tr-sm px-4 py-3 text-left text-sm font-medium leading-relaxed text-[#232931]">
                      This is an automated reply. You will receive an actual reply within 12 hours or so.
                    </div>
                  </div>
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-[2.5px] border-[#232931] bg-[#ffdc66] text-[#232931] shadow-[0_2px_0_#232931]">
                    <Bot className="h-5 w-5" />
                  </div>
                </div>

                {selectedTicket.adminMessage && (
                  <div className="flex items-start justify-end gap-3">
                    <div className="min-w-0 max-w-[85%] space-y-1.5 text-right">
                      <p className="text-xs font-bold text-[#617389]">
                        <span className="mr-2">Admin</span>
                        <strong className="text-[#232931]">Reply</strong>
                      </p>
                      <div className="gui-alert gui-alert-success rounded-tr-sm px-4 py-3 text-left text-sm font-semibold leading-relaxed">
                        {selectedTicket.adminMessage}
                      </div>
                    </div>
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-[2.5px] border-[#232931] bg-[#f05d30] text-white shadow-[0_2px_0_#232931]">
                      <ShieldCheck className="h-5 w-5" />
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="gui-panel p-5 sm:p-6 space-y-4">
              <h2 className="font-display text-xl font-bold text-[#232931]">Order Information</h2>
              <div className="space-y-3">
                <div>
                  <p className="text-xs font-extrabold uppercase tracking-wide text-[#617389]">Order ID</p>
                  <p className="mt-1 flex items-center gap-2 text-sm font-mono font-bold text-[#232931]">
                    <Package className="h-4 w-4 text-[#f05d30]" />
                    {selectedTicket.orderId}
                  </p>
                </div>
                <div className="border-t-2 border-dashed border-[#cbd5e1] pt-3">
                  <p className="text-xs font-extrabold uppercase tracking-wide text-[#617389]">Total Amount</p>
                  <p className="mt-1 text-base font-extrabold text-[#232931]">
                    {typeof selectedOrder?.total === "number" ? `$${(selectedOrder.total / 100).toFixed(2)}` : "—"}
                  </p>
                </div>
              </div>
            </section>
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}