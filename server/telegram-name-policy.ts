export const TELEGRAM_NAME_KEYWORD = "AnonymousRoad.cc";

export function hasRequiredTelegramName(
  firstName?: string | null,
  lastName?: string | null,
  requiredKeyword: string = TELEGRAM_NAME_KEYWORD,
): boolean {
  const keyword = requiredKeyword.trim();
  if (!keyword) return true;
  const displayName = `${firstName ?? ""} ${lastName ?? ""}`.toLowerCase();
  return displayName.includes(keyword.toLowerCase());
}