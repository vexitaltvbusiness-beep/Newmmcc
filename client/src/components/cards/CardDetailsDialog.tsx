import { CheckCircle2, Circle, ShoppingCart, X } from "lucide-react";

export type CardDetails = {
  id: number;
  maskedNumber: string;
  bin: string;
  city: string;
  state: string;
  zip: string;
  brand: string;
  type: string;
  level: string;
  issuer: string;
  country: string;
  base: string;
  price: number;
  extras?: string;
  features?: {
    email?: boolean;
    phone?: boolean;
    name?: boolean;
    address?: boolean;
  };
};

type CardDetailsDialogProps = {
  card: CardDetails;
  selected: boolean;
  onClose: () => void;
  onToggleSelection: () => void;
};

function featureAvailable(extras: string, feature: string) {
  const tokens = extras.split(/[|\t]/).map((token) => token.trim()).filter(Boolean);
  const joined = tokens.join(" ");
  switch (feature) {
    case "email":
      return /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(joined);
    case "phone":
      return /\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/.test(joined);
    case "name":
      return /\b[A-Z][a-z]{1,}\s+[A-Z][a-z]{1,}\b/.test(joined);
    case "address":
      return tokens.length >= 5;
    default:
      return false;
  }
}

function Detail({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: string;
  accent?: boolean;
}) {
  return (
    <div className="min-w-0 rounded-lg border-[2px] border-[#232931]/15 bg-[#fffdf7] px-3 py-2">
      <dt className="text-[11px] font-extrabold uppercase tracking-wide text-[#64748b]">{label}</dt>
      <dd className={`mt-0.5 break-words text-sm font-bold ${accent ? "font-mono text-[#1778ad]" : "text-[#232931]"}`}>
        {value || "—"}
      </dd>
    </div>
  );
}

export function CardDetailsDialog({
  card,
  selected,
  onClose,
  onToggleSelection,
}: CardDetailsDialogProps) {
  const features = [
    ["Email address", "email"],
    ["Full name", "name"],
    ["Phone number", "phone"],
    ["Billing address", "address"],
  ] as const;

  return (
    <div
      className="fixed inset-0 z-[95] flex items-start justify-center overflow-y-auto bg-[#19202a]/60 p-3 pt-[max(20px,env(safe-area-inset-top))] backdrop-blur-[2px] sm:items-center sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="gui-panel w-full max-w-xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="card-details-title"
      >
        <header className="gui-panel-gold flex items-center justify-between gap-4 rounded-none border-x-0 border-t-0 border-b-[2.5px] border-[#232931] px-5 py-4 shadow-none sm:px-6">
          <h2 id="card-details-title" className="font-display text-xl font-bold text-[#232931]">Card Details</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close card details"
            className="gui-circle-btn h-9 w-9 bg-white text-[#232931]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        <div className="p-5 sm:p-6">
          <dl className="grid grid-cols-2 gap-3 sm:gap-3.5">
            <Detail label="Card Number" value={card.maskedNumber} accent />
            <Detail label="BIN" value={card.bin} />
            <Detail label="City" value={card.city} />
            <Detail label="State" value={card.state} />
            <Detail label="ZIP" value={card.zip} />
            <Detail label="Brand" value={card.brand} />
            <Detail label="Type" value={card.type} />
            <Detail label="Level" value={card.level} />
            <Detail label="Issuer" value={card.issuer} />
            <Detail label="Country" value={card.country} />
            <Detail label="Base" value={card.base} />
            <Detail label="Price" value={`$${(card.price / 100).toFixed(2)}`} />
          </dl>

          <section className="mt-5 border-t-[2px] border-[#232931]/15 pt-4">
            <h3 className="font-display text-base font-bold text-[#232931]">Available Features</h3>
            <ul className="mt-3 space-y-2">
              {features.map(([label, key]) => {
                const available = typeof card.features?.[key] === "boolean"
                  ? Boolean(card.features[key])
                  : featureAvailable(card.extras ?? "", key);
                const Icon = available ? CheckCircle2 : Circle;
                return (
                  <li key={key} className="flex items-center justify-between gap-3 rounded-lg border-[2px] border-[#232931]/10 bg-[#fff8e6] px-3 py-2 text-sm font-bold">
                    <span className="text-[#232931]">{label}</span>
                    <span className={`inline-flex items-center gap-1.5 ${available ? "text-[#2c7a4b]" : "text-[#64748b]"}`}>
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      {available ? "Available" : "Not included"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <button
            type="button"
            onClick={onToggleSelection}
            className={`gui-btn mt-5 flex h-12 w-full items-center justify-center gap-2 text-sm ${
              selected ? "gui-btn-blue" : "gui-btn-orange"
            }`}
          >
            <ShoppingCart className="h-4 w-4" aria-hidden="true" />
            {selected ? "Remove from selection" : "Add to purchase selection"}
          </button>
        </div>
      </section>
    </div>
  );
}
