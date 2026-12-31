const SAFE_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "tg:"]);
const SAFE_HTTP_PROTOCOLS = new Set(["https:", "http:"]);

/**
 * Validates and normalizes an untrusted link URL so dangerous schemes like
 * `javascript:`, `data:`, or `vbscript:` can never execute when clicked.
 */
export function getSafeHref(
  rawUrl: unknown,
  options: { allowRelative?: boolean; allowTelegramScheme?: boolean } = {},
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (options.allowRelative !== false && trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    const allowed = options.allowTelegramScheme ? SAFE_EXTERNAL_PROTOCOLS : SAFE_HTTP_PROTOCOLS;
    if (!allowed.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates an image URL for `<img src>` sinks, allowing safe `/...` relative
 * paths, `https://`, `http://`, and explicitly typed `data:image/(png|jpeg|jpg|gif|webp);base64,...` previews.
 */
export function getSafeImageSrc(rawUrl: unknown, allowDataPreview = false): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  if (
    allowDataPreview &&
    /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)
  ) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (!SAFE_HTTP_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getSafeTelegramUsername(rawUsername: unknown): string {
  if (typeof rawUsername !== "string") return "";
  return rawUsername.trim().replace(/^@+/, "").replace(/[^a-zA-Z0-9_]/g, "");
}
