import { z } from "zod";
import { storage } from "./storage.js";
import { TELEGRAM_NAME_KEYWORD } from "./telegram-name-policy.js";
import { CLAIM_LIMIT_PER_WINDOW } from "./reward-claim-policy.js";
import { DAILY_REFERRAL_START_BONUS_CENTS } from "./telegram-referral-rewards.js";

export const TELEGRAM_DROPS_CONFIG_SETTING_KEY = "telegram_drops_channel_config";
export const TELEGRAM_DROPS_BROADCAST_HISTORY_KEY = "telegram_drops_broadcast_history";

export const customButtonSchema = z.object({
  label: z.string().trim().min(1, "Button label required").max(40, "Max 40 characters"),
  url: z
    .string()
    .trim()
    .url("Valid https:// or tg:// URL required")
    .refine((v) => /^https?:\/\//i.test(v) || /^tg:\/\//i.test(v), "Must start with http://, https://, or tg://"),
});

const optionalSafeUrlSchema = z
  .string()
  .trim()
  .max(300)
  .refine(
    (v) => v === "" || (/^(https?|tg):\/\//i.test(v) && (() => { try { new URL(v); return true; } catch { return false; } })()),
    "Must be empty or a valid http://, https://, or tg:// URL",
  );

export const telegramDropsConfigSchema = z.object({
  // Channel & Bot Connection
  brandName: z.string().trim().min(1).max(60),
  botUsername: z
    .string()
    .trim()
    .max(64)
    .transform((v) => v.replace(/^@+/, ""))
    .refine((v) => v === "" || /^[a-zA-Z0-9_]{3,64}$/.test(v), "Invalid Telegram bot username"),
  requiredChannelId: z.string().trim().max(128),
  requiredChannelTitle: z.string().trim().min(1).max(80),
  requiredChannelUrl: optionalSafeUrlSchema,
  requiredGroupId: z.string().trim().max(128),
  requiredGroupUrl: optionalSafeUrlSchema,
  channelAdminIds: z.string().trim().max(500),

  // Membership & Access Gates
  requireChannelMembership: z.boolean(),
  requireGroupMembership: z.boolean(),
  requireNameKeyword: z.boolean(),
  requiredNameKeyword: z.string().trim().min(1).max(64),
  suspensionDays: z.coerce.number().int().min(0).max(90),
  dropsEnabled: z.boolean(),
  dailyRewardsEnabled: z.boolean(),
  referralsEnabled: z.boolean(),

  // Claim Limits & Reward Economics
  claimLimitPerWindow: z.coerce.number().int().min(1).max(50),
  claimWindowHours: z.coerce.number().int().min(1).max(720),
  referralBonusClaims: z.coerce.number().int().min(0).max(20),
  dailyRewardCents: z.coerce.number().int().min(0).max(10000),
  dailyReferralExtraCents: z.coerce.number().int().min(0).max(5000),
  dailyReferralStartBonusCents: z.coerce.number().int().min(0).max(10000),

  // Channel Auto-Posting & Broadcast Defaults
  autoPostRestock: z.boolean(),
  autoPostTemplate: z.string().trim().min(1).max(1000),
  postClaimNoticeToChannel: z.boolean(),
  claimNoticeTemplate: z.string().trim().min(1).max(500),
  channelPostButtonLabel: z.string().trim().max(40),
  channelPostButtonUrl: optionalSafeUrlSchema,
  channelPostsSilent: z.boolean(),
  channelProtectContent: z.boolean(),

  // Bot Menu, Buttons & Messages
  welcomeMessage: z.string().trim().min(1).max(2000),
  dropDeliveryHeader: z.string().trim().min(1).max(200),
  dropDeliveryFooter: z.string().trim().max(300),
  emptyDropsMessage: z.string().trim().min(1).max(500),
  limitReachedMessage: z.string().trim().min(1).max(500),
  btnDailyReward: z.string().trim().min(1).max(40),
  btnDailyReferrals: z.string().trim().min(1).max(40),
  btnClaimDrops: z.string().trim().min(1).max(40),
  btnCreditStatus: z.string().trim().min(1).max(40),
  btnJoinChannel: z.string().trim().min(1).max(40),
  customButtons: z.array(customButtonSchema).max(4),
});

export type TelegramDropsConfig = z.infer<typeof telegramDropsConfigSchema>;
export type TelegramCustomButton = z.infer<typeof customButtonSchema>;

export interface TelegramBroadcastLogEntry {
  id: string;
  message: string;
  buttonLabel?: string;
  buttonUrl?: string;
  channelId: string;
  messageId?: number;
  pinned?: boolean;
  sentAt: string;
  sentBy?: string;
}

export function getDefaultTelegramDropsConfig(): TelegramDropsConfig {
  const envChannelId = (process.env.DAILY_REWARDS_CHANNEL_ID ?? "").trim();
  const envDailyJoinUrl = (process.env.DAILY_REWARDS_JOIN_URL ?? "").trim();
  const envGroupId = (process.env.TELEGRAM_GROUP_ID ?? process.env.Telegram_group_id ?? "").trim();
  const envJoinUrl = (process.env.TELEGRAM_JOIN_URL ?? "https://t.me/+vjdwpaHo_oVlMDNh").trim();
  const envBotUsername = (process.env.TELEGRAM_BOT_USERNAME ?? process.env.BOT_USERNAME ?? "OmniMarketCCBot")
    .trim()
    .replace(/^@+/, "");

  return {
    brandName: "FoxyCards",
    botUsername: envBotUsername || "OmniMarketCCBot",
    requiredChannelId: envChannelId,
    requiredChannelTitle: "FoxyCards Drops Channel",
    requiredChannelUrl: envDailyJoinUrl || envJoinUrl,
    requiredGroupId: envGroupId,
    requiredGroupUrl: envJoinUrl,
    channelAdminIds: (process.env.TELEGRAM_ADMIN_IDS ?? "").trim(),

    requireChannelMembership: Boolean(envChannelId),
    requireGroupMembership: Boolean(envGroupId),
    requireNameKeyword: true,
    requiredNameKeyword: "FoxyCards",
    suspensionDays: 3,
    dropsEnabled: true,
    dailyRewardsEnabled: true,
    referralsEnabled: true,

    claimLimitPerWindow: CLAIM_LIMIT_PER_WINDOW,
    claimWindowHours: 24,
    referralBonusClaims: 1,
    dailyRewardCents: 100,
    dailyReferralExtraCents: 10,
    dailyReferralStartBonusCents: DAILY_REFERRAL_START_BONUS_CENTS,

    autoPostRestock: false,
    autoPostTemplate:
      "🎁 *New Drops Restocked!*\n\nAdded *{addedCount}* fresh drop(s) to *{brandName}*.\nAvailable inventory: *{availableCount}*\n\nTap below to claim yours now!",
    postClaimNoticeToChannel: false,
    claimNoticeTemplate: "⚡ A drop was just claimed in *{brandName}*! Remaining inventory: *{availableCount}*",
    channelPostButtonLabel: "🎁 Claim Drops",
    channelPostButtonUrl: "",
    channelPostsSilent: false,
    channelProtectContent: false,

    welcomeMessage:
      "👋 Welcome to *{brandName}* rewards & drops!\n\n" +
      "Join our channel, keep *{keyword}* in your Telegram first or last name, and link your {brandName} account to receive {dailyReward} automatically each qualifying day.\n\n" +
      "🔗 *Link your account:* On the {brandName} website, open Profile → Link Telegram Account → Generate Telegram link code. Then send /link CODE to this bot in a private chat.\n\n" +
      "💰 *Referrals:* Share your /dailyref link to earn {referralBonus} for each new user who starts the bot through your link.\n\n" +
      "🎁 *Drops:* Claim up to {claimLimit} drop(s) every {windowHours}h with /claim.",
    dropDeliveryHeader: "🎁 *Your drop:*",
    dropDeliveryFooter: "Claims remaining in this window: {remaining}",
    emptyDropsMessage: "📭 There are no drops available right now. Please check back later.",
    limitReachedMessage: "⏳ Your drop-claim allowance is used. Try again after {windowHours} hours.",
    btnDailyReward: "💸 Daily reward",
    btnDailyReferrals: "💰 Earn $1 per referral",
    btnClaimDrops: "🎁 Claim Drops",
    btnCreditStatus: "👤 Credit status",
    btnJoinChannel: "📣 Join our channel",
    customButtons: [],
  };
}

let cachedConfig: { value: TelegramDropsConfig; expiresAt: number } | null = null;
const CONFIG_CACHE_TTL_MS = 5_000;

export function invalidateTelegramDropsConfigCache() {
  cachedConfig = null;
}

const LEGACY_TELEGRAM_JOIN_URL = "https://t.me/+uh_mmVGlIZFjM2Ux";
export const DEFAULT_TELEGRAM_JOIN_URL = "https://t.me/+vjdwpaHo_oVlMDNh";

export function normalizeLegacyTelegramUrls<T extends TelegramDropsConfig>(config: T): T {
  const replaceUrl = (value: string) =>
    value.trim() === LEGACY_TELEGRAM_JOIN_URL ? DEFAULT_TELEGRAM_JOIN_URL : value;
  return {
    ...config,
    requiredChannelUrl: replaceUrl(config.requiredChannelUrl),
    requiredGroupUrl: replaceUrl(config.requiredGroupUrl),
    channelPostButtonUrl: replaceUrl(config.channelPostButtonUrl),
    customButtons: (config.customButtons ?? []).map((btn) => ({
      ...btn,
      url: replaceUrl(btn.url),
    })),
  };
}

export async function getTelegramDropsConfig(): Promise<TelegramDropsConfig> {
  if (cachedConfig && Date.now() < cachedConfig.expiresAt) {
    return cachedConfig.value;
  }
  const defaults = getDefaultTelegramDropsConfig();
  try {
    const raw = await storage.getSetting(TELEGRAM_DROPS_CONFIG_SETTING_KEY, "");
    if (!raw) {
      cachedConfig = { value: defaults, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
      return defaults;
    }
    const parsedJson = JSON.parse(raw);
    const merged = { ...defaults, ...(typeof parsedJson === "object" && parsedJson ? parsedJson : {}) };
    const validated = telegramDropsConfigSchema.safeParse(merged);
    const value = normalizeLegacyTelegramUrls(validated.success ? validated.data : defaults);
    cachedConfig = { value, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
    return value;
  } catch {
    return defaults;
  }
}

export async function saveTelegramDropsConfig(
  input: unknown,
): Promise<TelegramDropsConfig> {
  const current = await getTelegramDropsConfig();
  const merged = {
    ...current,
    ...(typeof input === "object" && input ? input : {}),
  };
  const parsed = telegramDropsConfigSchema.parse(merged);
  await storage.setSetting(TELEGRAM_DROPS_CONFIG_SETTING_KEY, JSON.stringify(parsed));
  cachedConfig = { value: parsed, expiresAt: Date.now() + CONFIG_CACHE_TTL_MS };
  return parsed;
}

export function renderTelegramTemplate(
  template: string,
  vars: Record<string, string | number | undefined | null>,
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => {
    const val = vars[key];
    return val === undefined || val === null ? "" : String(val);
  });
}

export function getEffectiveChannelId(config: TelegramDropsConfig): string {
  return config.requiredChannelId.trim() || (process.env.DAILY_REWARDS_CHANNEL_ID ?? "").trim();
}

export function getEffectiveChannelUrl(config: TelegramDropsConfig): string {
  return (
    config.requiredChannelUrl.trim() ||
    config.requiredGroupUrl.trim() ||
    (process.env.DAILY_REWARDS_JOIN_URL ?? "").trim() ||
    (process.env.TELEGRAM_JOIN_URL ?? DEFAULT_TELEGRAM_JOIN_URL).trim()
  );
}

export function getEffectiveGroupId(config: TelegramDropsConfig): string {
  return config.requiredGroupId.trim() || (process.env.TELEGRAM_GROUP_ID ?? process.env.Telegram_group_id ?? "").trim();
}

export function getEffectiveNameKeyword(config: TelegramDropsConfig): string {
  return config.requiredNameKeyword.trim() || TELEGRAM_NAME_KEYWORD;
}

export function getEffectiveAdminIdSet(config: TelegramDropsConfig): Set<string> {
  const combined = [
    process.env.TELEGRAM_ADMIN_IDS ?? "",
    config.channelAdminIds ?? "",
  ]
    .join(",")
    .split(/[\s,]+/)
    .map((id) => id.trim())
    .filter(Boolean);
  return new Set(combined);
}

export function toPublicTelegramDropsConfig(config: TelegramDropsConfig) {
  return {
    brandName: config.brandName,
    botUsername: config.botUsername,
    requiredChannelTitle: config.requiredChannelTitle,
    requiredChannelUrl: getEffectiveChannelUrl(config),
    requiredGroupUrl: config.requiredGroupUrl || getEffectiveChannelUrl(config),
    requireChannelMembership: config.requireChannelMembership,
    requireNameKeyword: config.requireNameKeyword,
    requiredNameKeyword: config.requiredNameKeyword,
    dropsEnabled: config.dropsEnabled,
    dailyRewardsEnabled: config.dailyRewardsEnabled,
    referralsEnabled: config.referralsEnabled,
    claimLimitPerWindow: config.claimLimitPerWindow,
    claimWindowHours: config.claimWindowHours,
    referralBonusClaims: config.referralBonusClaims,
    dailyRewardCents: config.dailyRewardCents,
    dailyReferralExtraCents: config.dailyReferralExtraCents,
    dailyReferralStartBonusCents: config.dailyReferralStartBonusCents,
    customButtons: config.customButtons,
  };
}

export async function getBroadcastHistory(): Promise<TelegramBroadcastLogEntry[]> {
  try {
    const raw = await storage.getSetting(TELEGRAM_DROPS_BROADCAST_HISTORY_KEY, "[]");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function appendBroadcastHistory(entry: TelegramBroadcastLogEntry): Promise<TelegramBroadcastLogEntry[]> {
  const existing = await getBroadcastHistory();
  const next = [entry, ...existing].slice(0, 20);
  await storage.setSetting(TELEGRAM_DROPS_BROADCAST_HISTORY_KEY, JSON.stringify(next));
  return next;
}
