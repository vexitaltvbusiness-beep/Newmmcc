function escapeCsvCell(value: unknown): string {
  let str = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatIsoDate(value: unknown): string {
  if (!value) return "";
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function formatUsdAmount(cents: unknown): string {
  const amount = typeof cents === "number" ? cents : Number(cents ?? 0);
  return (Number.isFinite(amount) ? amount / 100 : 0).toFixed(2);
}

export function formatOrdersToCsv(orders: any[]): string {
  const headers = [
    "Order ID",
    "Date",
    "Status",
    "Category",
    "Items Count",
    "Purchased Items",
    "Payment Method",
    "Total (USD)",
    "Paid (USD)",
    "Delivered Content",
  ];

  const rows: string[] = [headers.map(escapeCsvCell).join(",")];

  for (const order of orders) {
    const orderId = String(order.orderId ?? order.id ?? "");
    const items = Array.isArray(order.items) ? order.items : [];
    const isAch = orderId.startsWith("ACH-");
    const isCard =
      orderId.startsWith("CARD-") ||
      (!isAch && items.some((i: any) => i.itemType === "card" || i.cardId != null));
    const category = isCard ? "Card" : isAch ? "ACH" : "Log";

    const itemDescriptions = items.map((item: any) => {
      const name =
        item.productName ||
        item.variant?.product?.name ||
        item.variant?.name ||
        (item.itemType === "card" ? "Card" : "Product");
      const qty = item.quantity ?? 1;
      return qty > 1 ? `${name} (x${qty})` : String(name);
    });

    const deliveredParts: string[] = [];
    for (const item of items) {
      if (item.stockItem?.content) {
        deliveredParts.push(String(item.stockItem.content));
      }
      if (item.card) {
        const cardDetails = [
          item.card.cardNumber,
          item.card.expiry,
          item.card.cvv,
          item.card.country,
          item.card.extras,
        ]
          .filter(Boolean)
          .join("|");
        if (cardDetails) deliveredParts.push(cardDetails);
      }
    }
    if (deliveredParts.length === 0 && order.deliveryContent) {
      deliveredParts.push(String(order.deliveryContent));
    }

    const isPaidStatus =
      order.status === "fulfilled" ||
      order.status === "delivering" ||
      order.status === "replaced" ||
      order.status === "paid";
    const paidCents =
      order.paidAmount !== undefined && order.paidAmount !== null
        ? order.paidAmount
        : isPaidStatus
          ? order.total
          : 0;

    const row = [
      orderId,
      formatIsoDate(order.createdAt),
      order.status ?? "Unknown",
      category,
      String(items.length),
      itemDescriptions.join(" | "),
      order.paymentMethod || "Wallet",
      formatUsdAmount(order.total),
      formatUsdAmount(paidCents),
      deliveredParts.join(" ; "),
    ];

    rows.push(row.map(escapeCsvCell).join(","));
  }

  return `${rows.join("\n")}\n`;
}

export function triggerCsvDownload(csvContent: string, filename?: string) {
  const date = new Date().toISOString().slice(0, 10);
  const finalFilename = filename || `order-history-${date}.csv`;
  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = finalFilename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
