export interface CardCatalogSummary {
  bin: string;
  city: string;
  state: string;
  zip: string;
  features: {
    email: boolean;
    phone: boolean;
    name: boolean;
    address: boolean;
    dob: boolean;
    ssn: boolean;
    ip: boolean;
    userAgent: boolean;
  };
}

const US_STATES = new Set([
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID", "IL", "IN", "IA",
  "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ",
  "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT",
  "VA", "WA", "WV", "WI", "WY", "DC",
]);

export function sanitizeMaskedPan(cardNumber?: string | null, maskedCard?: string | null): string {
  const digits = String(cardNumber ?? maskedCard ?? "").replace(/\D/g, "");
  if (digits.length >= 12) {
    return `${digits.slice(0, 6)}${"*".repeat(digits.length - 10)}${digits.slice(-4)}`;
  }
  if (digits.length >= 10) {
    return `${digits.slice(0, 6)}******${digits.slice(-4)}`;
  }
  if (digits.length >= 4) {
    return `****${digits.slice(-4)}`;
  }
  return "****";
}

export function extractCatalogCardSummary(cardNumber?: string | null, extras?: string | null): CardCatalogSummary {
  const bin = String(cardNumber ?? "").replace(/\D/g, "").slice(0, 6);
  const rawExtras = String(extras ?? "");
  const parts = rawExtras.split(/[|\t]/);

  let state = "";
  const stateTokens = rawExtras.split(/[|\t:;,]+/).map((t) => t.trim().toUpperCase()).filter(Boolean);
  for (const token of stateTokens) {
    if (US_STATES.has(token)) {
      state = token;
      break;
    }
  }

  let city = "";
  const stateIndex = parts.findIndex((part) => US_STATES.has(part.trim().toUpperCase()));
  if (stateIndex >= 1) {
    for (let i = stateIndex - 1; i >= 0; i--) {
      const candidate = parts[i].trim();
      if (candidate && candidate.length > 1 && !/^\d/.test(candidate) && !candidate.includes("@") && !candidate.includes(".")) {
        city = candidate.length > 22 ? `${candidate.slice(0, 20)}…` : candidate;
        break;
      }
    }
  }

  let zip = "";
  const zipTokens = rawExtras.split(/[|\t:;,\s]+/).map((t) => t.trim()).filter(Boolean);
  for (const token of zipTokens) {
    const match = token.match(/^(\d{5})(?:-\d{4})?$/);
    if (match) {
      const numeric = Number.parseInt(match[1], 10);
      if (numeric >= 501 && numeric <= 99950 && !(numeric >= 1900 && numeric <= 2100)) {
        zip = match[1];
        break;
      }
    }
  }

  const pipeParts = parts.map((p) => p.trim()).filter(Boolean);

  return {
    bin,
    city,
    state,
    zip,
    features: {
      email: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(rawExtras),
      phone: /\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/.test(rawExtras),
      name: /\b[A-Z][a-z]{1,}\s+[A-Z][a-z]{1,}\b/.test(rawExtras),
      address: pipeParts.length >= 5,
      dob: /\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:\d{2}|\d{4})\b/i.test(rawExtras),
      ssn: /\b\d{3}-?\d{2}-?\d{4}\b/.test(rawExtras),
      ip: /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(rawExtras),
      userAgent: /\b(?:Mozilla|Chrome|Safari|Firefox|Android|iPhone|Windows)\b/i.test(rawExtras),
    },
  };
}
