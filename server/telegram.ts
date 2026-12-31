import { Bot, InlineKeyboard, type Context } from "grammy";
import { createHash } from "crypto";
import { pool } from "./db.js";
import { log } from "./logger.js";
import { getClaimAccess } from "./reward-claim-policy.js";
import { MAX_LICENSE_FILE_BYTES, parseLicenseKeyFile } from "./license-key-file.js";
import { hasRequiredTelegramName } from "./telegram-name-policy.js";
import { isRequiredChannelMember } from "./telegram-channel-policy.js";
import { ensureTelegramReferralSchema } from "./telegram-referrals.js";
import { payPendingDailyReferralStartBonuses } from "./telegram-referral-rewards.js";
import {
  getEffectiveAdminIdSet,
  getEffectiveChannelId,
  getEffectiveChannelUrl,
  getEffectiveGroupId,
  getEffectiveNameKeyword,
  getTelegramDropsConfig,
  renderTelegramTemplate,
  type TelegramDropsConfig,
} from "./telegram-drops-config.js";

const MD = { parse_mode: "Markdown" as const };

function getTelegramToken() {
  return process.env.TELEGRAM_BOT_TOKEN ?? process.env.BOT_TOKEN;
}

function getMatch(ctx: Context) {
  return (typeof ctx.match === "string" ? ctx.match : ctx.match?.[0] ?? "").trim();
}

function getChatId(ctx: Context) {
  return String(ctx.from?.id ?? ctx.chat?.id ?? "");
}

function formatCents(cents: number): string {
  return `$${(Math.max(0, Number(cents) || 0) / 100).toFixed(2)}`;
}

function buildBotKeyboard(config: TelegramDropsConfig) {
  const keyboard = new InlineKeyboard();
  const row1Buttons: Array<{ text: string; cb: string }> = [];
  if (config.dailyRewardsEnabled) {
    row1Buttons.push({ text: config.btnDailyReward || "💸 Daily reward", cb: "daily_reward" });
  }
  if (config.referralsEnabled) {
    row1Buttons.push({ text: config.btnDailyReferrals || "💰 Earn $1 per referral", cb: "daily_referrals" });
  }
  if (row1Buttons.length > 0) {
    for (const btn of row1Buttons) keyboard.text(btn.text, btn.cb);
    keyboard.row();
  }

  if (config.dropsEnabled) {
    keyboard.text(config.btnClaimDrops || "🎁 Claim Drops", "claim_reward");
  }
  keyboard.text(config.btnCreditStatus || "👤 Credit status", "account_status");
  keyboard.row();

  const channelUrl = getEffectiveChannelUrl(config);
  if (channelUrl) {
    keyboard.url(config.btnJoinChannel || "📣 Join our channel", channelUrl);
  }

  for (const custom of config.customButtons ?? []) {
    if (custom.label && custom.url) {
      keyboard.row().url(custom.label, custom.url);
    }
  }
  return keyboard;
}

function buildChannelPostKeyboard(
  config: TelegramDropsConfig,
  overrideLabel?: string,
  overrideUrl?: string,
) {
  const label = (overrideLabel ?? config.channelPostButtonLabel ?? "").trim();
  if (!label) return undefined;
  const fallbackBotUrl = config.botUsername ? `https://t.me/${config.botUsername}?start=claim` : getEffectiveChannelUrl(config);
  const url = (overrideUrl ?? config.channelPostButtonUrl ?? "").trim() || fallbackBotUrl;
  if (!url) return undefined;
  return new InlineKeyboard().url(label, url);
}

export async function postToDropsChannel(options: {
  message: string;
  buttonLabel?: string;
  buttonUrl?: string;
  silent?: boolean;
  protectContent?: boolean;
  pin?: boolean;
}): Promise<{ ok: true; chatId: string; messageId: number } | { ok: false; error: string }> {
  const token = getTelegramToken();
  if (!token) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured on the server." };
  }
  const config = await getTelegramDropsConfig();
  const channelId = getEffectiveChannelId(config);
  if (!channelId) {
    return { ok: false, error: "Target Telegram Drops Channel ID is not configured." };
  }

  const bot = new Bot(token);
  const replyMarkup = buildChannelPostKeyboard(config, options.buttonLabel, options.buttonUrl);
  try {
    const sent = await bot.api.sendMessage(channelId, options.message, {
      ...MD,
      disable_notification: options.silent ?? config.channelPostsSilent,
      protect_content: options.protectContent ?? config.channelProtectContent,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (options.pin && sent?.message_id) {
      await bot.api
        .pinChatMessage(channelId, sent.message_id, {
          disable_notification: options.silent ?? config.channelPostsSilent,
        })
        .catch((err) => console.warn("[telegram] failed to pin channel message:", err?.message ?? err));
    }
    return { ok: true, chatId: String(sent.chat?.id ?? channelId), messageId: sent.message_id };
  } catch (error: any) {
    const detail = error?.description || error?.message || "Failed to send message to channel.";
    return { ok: false, error: detail };
  }
}

export async function autoPostRestockAnnouncement(addedCount: number, availableCount: number) {
  if (addedCount <= 0) return null;
  const config = await getTelegramDropsConfig();
  if (!config.autoPostRestock) return null;
  const channelId = getEffectiveChannelId(config);
  const token = getTelegramToken();
  if (!channelId || !token) return null;

  const message = renderTelegramTemplate(config.autoPostTemplate, {
    brandName: config.brandName,
    keyword: getEffectiveNameKeyword(config),
    addedCount,
    availableCount,
    claimLimit: config.claimLimitPerWindow,
    windowHours: config.claimWindowHours,
    dailyReward: formatCents(config.dailyRewardCents),
    referralBonus: formatCents(config.dailyReferralStartBonusCents),
  });

  const result = await postToDropsChannel({ message });
  if (!result.ok) {
    console.warn("[telegram] auto restock post skipped:", result.error);
  }
  return result;
}

export async function inspectDropsChannelStatus() {
  const config = await getTelegramDropsConfig();
  const channelId = getEffectiveChannelId(config);
  const token = getTelegramToken();
  if (!token) {
    return {
      botTokenConfigured: false,
      channelConfigured: Boolean(channelId),
      connected: false,
      error: "TELEGRAM_BOT_TOKEN environment variable is not set.",
    };
  }
  const bot = new Bot(token);
  let botInfo: { id: number; username?: string; firstName: string } | null = null;
  try {
    const me = await bot.api.getMe();
    botInfo = { id: me.id, username: me.username, firstName: me.first_name };
  } catch (error: any) {
    return {
      botTokenConfigured: true,
      channelConfigured: Boolean(channelId),
      connected: false,
      error: error?.description || error?.message || "Bot token authentication failed.",
    };
  }

  if (!channelId) {
    return {
      botTokenConfigured: true,
      channelConfigured: false,
      connected: false,
      bot: botInfo,
      error: "Bot is online, but no Required / Drops Channel ID is configured yet.",
    };
  }

  try {
    const chat = await bot.api.getChat(channelId);
    const memberCount = await bot.api.getChatMemberCount(channelId).catch(() => null);
    return {
      botTokenConfigured: true,
      channelConfigured: true,
      connected: true,
      bot: botInfo,
      channel: {
        id: String(chat.id),
        title: "title" in chat ? chat.title : config.requiredChannelTitle,
        username: "username" in chat ? chat.username : undefined,
        type: chat.type,
        memberCount,
      },
    };
  } catch (error: any) {
    return {
      botTokenConfigured: true,
      channelConfigured: true,
      connected: false,
      bot: botInfo,
      error: error?.description || error?.message || "Bot cannot access that channel ID. Make sure the bot is an admin in the channel.",
    };
  }
}

async function requiredChannelGate(ctx: Context, bot: Bot, config: TelegramDropsConfig) {
  if (!config.requireChannelMembership) return true;
  const channelId = getEffectiveChannelId(config);
  const joinUrl = getEffectiveChannelUrl(config);
  const userId = ctx.from?.id;
  if (!userId) return false;
  if (!channelId) {
    console.error("[telegram] required channel gate blocked an update: channel ID is not configured");
    await ctx.reply(`The required ${config.brandName} channel is not configured right now. Please try again later.`);
    return false;
  }

  let isMember = false;
  try {
    const member = await bot.api.getChatMember(channelId, userId);
    isMember = isRequiredChannelMember(member.status, member.status === "restricted" ? member.is_member : undefined);
  } catch (error: any) {
    console.error("[telegram] required channel membership check failed:", error?.message ?? error);
    const keyboard = new InlineKeyboard();
    if (joinUrl) keyboard.url(`📣 Join ${config.requiredChannelTitle || "the channel"}`, joinUrl).row();
    keyboard.text("✅ Check membership", "required_channel_check");
    await ctx.reply(
      `I couldn't verify your channel membership. Join the required ${config.brandName} channel if needed, then tap “Check membership” or send /start again.`,
      { reply_markup: keyboard },
    );
    return false;
  }

  if (isMember) return true;
  const keyboard = new InlineKeyboard();
  if (joinUrl) keyboard.url(`📣 Join ${config.requiredChannelTitle || "the channel"}`, joinUrl).row();
  keyboard.text("✅ Check membership", "required_channel_check");
  await ctx.reply(
    `🔒 Join *${config.requiredChannelTitle || config.brandName}* before using any bot command. After joining, tap “Check membership” or send /start again.`,
    { ...MD, reply_markup: keyboard },
  );
  return false;
}

function checkMemberName(ctx: Context, config: TelegramDropsConfig): boolean {
  if (!config.requireNameKeyword) return true;
  return hasRequiredTelegramName(ctx.from?.first_name, ctx.from?.last_name, getEffectiveNameKeyword(config));
}

async function linkDailyRewards(ctx: Context, providedCode?: string) {
  const config = await getTelegramDropsConfig();
  const keyword = getEffectiveNameKeyword(config);
  const botHandle = config.botUsername ? `@${config.botUsername}` : "the bot";

  if (ctx.chat?.type !== "private") {
    await ctx.reply(
      `To link your account: on the ${config.brandName} website open Profile → Link Telegram Account → Generate Telegram link code. Then send /link CODE to ${botHandle} in a private chat.`,
    );
    return;
  }
  if (!checkMemberName(ctx, config)) {
    await ctx.reply(`Add ${keyword} to your first or last name before linking your account.`);
    return;
  }
  const code = (providedCode ?? getMatch(ctx)).replace(/\s+/g, "").toUpperCase();
  if (!/^[A-F0-9]{10}$/.test(code)) {
    await ctx.reply(
      `Get your one-time code on the ${config.brandName} website: Profile → Link Telegram Account → Generate Telegram link code. Then send /link CODE here in this private chat.`,
    );
    return;
  }
  const codeHash = createHash("sha256").update(code).digest("hex");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`daily-link:${ctx.from!.id}`]);
    const result = await client.query(
      `SELECT user_id FROM telegram_daily_reward_link_codes
       WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > NOW() FOR UPDATE`,
      [codeHash],
    );
    const userId = result.rows[0]?.user_id;
    if (!userId) {
      await client.query("ROLLBACK");
      await ctx.reply(
        `That code is invalid or expired. On the ${config.brandName} website open Profile → Link Telegram Account and generate a new code.`,
      );
      return;
    }
    const alreadyLinked = await client.query(
      `SELECT 1 FROM telegram_daily_reward_accounts
       WHERE chat_id = $1 OR user_id = $2 LIMIT 1`,
      [String(ctx.from!.id), userId],
    );
    if (alreadyLinked.rows[0]) {
      await client.query("ROLLBACK");
      await ctx.reply(`This Telegram account or ${config.brandName} account is already linked.`);
      return;
    }
    await client.query(
      `INSERT INTO telegram_daily_reward_accounts (chat_id, user_id) VALUES ($1, $2)`,
      [String(ctx.from!.id), userId],
    );
    await client.query(
      `UPDATE telegram_daily_reward_link_codes SET consumed_at = NOW() WHERE code_hash = $1`,
      [codeHash],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[telegram] daily rewards account linking failed:", error);
    await ctx.reply("Could not link your account right now. Please generate a new code and try again.");
    return;
  } finally {
    client.release();
  }

  let paidReferralCount = 0;
  const bonusCents = config.dailyReferralStartBonusCents;
  if (config.referralsEnabled && bonusCents > 0) {
    try {
      paidReferralCount = await payPendingDailyReferralStartBonuses(String(ctx.from!.id), pool, bonusCents);
    } catch (error) {
      console.error("[telegram] pending referral bonus payout failed after account linking:", error);
    }
  }
  const totalPaidCents = paidReferralCount * bonusCents;
  const bonusNote = paidReferralCount > 0
    ? `\n\n💰 We also added ${formatCents(totalPaidCents)} for ${paidReferralCount} new referral${paidReferralCount === 1 ? "" : "s"}.`
    : "";
  await ctx.reply(
    `✅ Your ${config.brandName} account is securely linked. Eligible daily rewards are credited automatically. Share /dailyref to earn ${formatCents(bonusCents)} for each new user who starts the bot through your link.${bonusNote}`,
  );
}

async function grantDailyReward(chatId: string, config?: TelegramDropsConfig) {
  const cfg = config ?? (await getTelegramDropsConfig());
  if (!cfg.dailyRewardsEnabled || cfg.dailyRewardCents <= 0) {
    return { status: "disabled" as const };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`daily-reward:${chatId}`]);
    const account = await client.query(
      `SELECT a.user_id, u.is_banned
       FROM telegram_daily_reward_accounts a JOIN users u ON u.id = a.user_id
       WHERE a.chat_id = $1 FOR UPDATE OF a`,
      [chatId],
    );
    const userId = account.rows[0]?.user_id;
    if (!userId) {
      await client.query("ROLLBACK");
      return { status: "unlinked" as const };
    }
    if (account.rows[0].is_banned) {
      await client.query("ROLLBACK");
      return { status: "ineligible" as const };
    }
    const previous = await client.query(
      `SELECT amount_cents FROM telegram_daily_reward_claims
       WHERE chat_id = $1 AND reward_date = CURRENT_DATE`,
      [chatId],
    );
    if (previous.rows[0]) {
      await client.query("ROLLBACK");
      return { status: "already_paid" as const, amountCents: Number(previous.rows[0].amount_cents) };
    }
    const referral = cfg.referralsEnabled
      ? await client.query(
          `SELECT r.id
           FROM telegram_daily_reward_referrals r
           JOIN telegram_daily_reward_accounts referrer ON referrer.chat_id = r.referrer_chat_id
           WHERE r.referred_chat_id = $1`,
          [chatId],
        )
      : { rows: [] };
    const amountCents = cfg.dailyRewardCents + (referral.rows[0] ? cfg.dailyReferralExtraCents : 0);
    await client.query(
      `INSERT INTO telegram_daily_reward_claims (chat_id, user_id, amount_cents)
       VALUES ($1, $2, $3)`,
      [chatId, userId, amountCents],
    );
    await client.query(`UPDATE users SET balance = balance + $1 WHERE id = $2`, [amountCents, userId]);
    await client.query(
      `INSERT INTO transactions (user_id, amount, type, description)
       VALUES ($1, $2, 'daily_reward', 'Telegram daily reward')`,
      [userId, amountCents],
    );
    await client.query("COMMIT");
    return { status: "paid" as const, amountCents };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function runDailyRewardSweep(bot: Bot) {
  const lockClient = await pool.connect();
  let lockAcquired = false;
  try {
    const lock = await lockClient.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      ["nexuscc-daily-reward-sweep"],
    );
    lockAcquired = Boolean(lock.rows[0]?.locked);
    if (!lockAcquired) return;
    await ensureTelegramReferralSchema();
    const config = await getTelegramDropsConfig();
    if (!config.dailyRewardsEnabled || config.dailyRewardCents <= 0) return;

    const channelId = getEffectiveChannelId(config);
    if (config.requireChannelMembership && !channelId) {
      console.error("[telegram] daily reward sweep skipped: channel ID is not configured");
      return;
    }

    const candidates = await pool.query(
      `SELECT a.chat_id
       FROM telegram_daily_reward_accounts a
       JOIN users u ON u.id = a.user_id AND u.is_banned = FALSE
       LEFT JOIN telegram_daily_reward_claims c
         ON c.chat_id = a.chat_id AND c.reward_date = CURRENT_DATE
       WHERE c.id IS NULL
       ORDER BY a.linked_at`,
    );
    const keyword = getEffectiveNameKeyword(config);
    for (const candidate of candidates.rows) {
      const chatId = String(candidate.chat_id);
      try {
        if (config.requireChannelMembership && channelId) {
          const member = await bot.api.getChatMember(channelId, Number(chatId));
          if (!isRequiredChannelMember(member.status, member.status === "restricted" ? member.is_member : undefined)) continue;
          if (config.requireNameKeyword && !hasRequiredTelegramName(member.user.first_name, member.user.last_name, keyword)) continue;
        } else if (config.requireNameKeyword) {
          const chat = await bot.api.getChat(Number(chatId));
          const first = "first_name" in chat ? chat.first_name : "";
          const last = "last_name" in chat ? chat.last_name : "";
          if (!hasRequiredTelegramName(first, last, keyword)) continue;
        }
        const result = await grantDailyReward(chatId, config);
        if (result.status === "paid") {
          await bot.api.sendMessage(
            Number(chatId),
            `✅ Your automatic ${config.brandName} daily reward of ${formatCents(result.amountCents)} has been added to your balance.`,
          ).catch((error) => console.warn("[telegram] could not notify daily reward recipient:", error?.message ?? error));
        }
      } catch (error: any) {
        console.error(`[telegram] daily reward sweep failed for chat ${chatId}:`, error?.message ?? error);
      }
    }
  } catch (error) {
    console.error("[telegram] daily reward sweep failed:", error);
  } finally {
    if (lockAcquired) {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", ["nexuscc-daily-reward-sweep"]).catch(() => {});
    }
    lockClient.release();
  }
}

let dailyRewardSweepTimer: NodeJS.Timeout | undefined;

function startDailyRewardSweeper(bot: Bot) {
  if (dailyRewardSweepTimer) return;
  void runDailyRewardSweep(bot);
  dailyRewardSweepTimer = setInterval(() => void runDailyRewardSweep(bot), 15 * 60 * 1000);
  dailyRewardSweepTimer.unref?.();
}

async function claimDailyReward(ctx: Context) {
  const config = await getTelegramDropsConfig();
  if (!config.dailyRewardsEnabled) {
    await ctx.reply("Daily rewards are currently paused.", { reply_markup: buildBotKeyboard(config) });
    return;
  }
  const keyword = getEffectiveNameKeyword(config);
  const botHandle = config.botUsername ? `@${config.botUsername}` : "the bot";
  if (ctx.chat?.type !== "private") {
    await ctx.reply("Check daily rewards in a private chat with the bot.");
    return;
  }
  if (!checkMemberName(ctx, config)) {
    await ctx.reply(`Keep ${keyword} in your first or last name to earn the daily reward.`);
    return;
  }
  const chatId = String(ctx.from?.id ?? "");
  try {
    const result = await grantDailyReward(chatId, config);
    if (result.status === "disabled") {
      await ctx.reply("Daily rewards are currently paused.");
      return;
    }
    if (result.status === "unlinked") {
      await ctx.reply(
        `Link your account first: on the ${config.brandName} website open Profile → Link Telegram Account → Generate Telegram link code. Then send /link CODE to ${botHandle} in a private chat.`,
      );
      return;
    }
    if (result.status === "ineligible") {
      await ctx.reply("This account is not eligible for daily rewards.");
      return;
    }
    if (result.status === "already_paid") {
      await ctx.reply(`Today's automatic reward of ${formatCents(result.amountCents)} has already been added to your balance.`);
      return;
    }
    await ctx.reply(
      `✅ Today's automatic reward of ${formatCents(result.amountCents)} has been added to your ${config.brandName} balance.`,
    );
  } catch (error) {
    console.error("[telegram] daily reward status check failed:", error);
    await ctx.reply("Your reward status could not be checked. Please try again.");
  }
}

let dropSchemaPromise: Promise<void> | null = null;

export async function ensureDropSchema() {
  if (!dropSchemaPromise) {
    dropSchemaPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS telegram_license_drops (
          id BIGSERIAL PRIMARY KEY,
          license_key TEXT NOT NULL UNIQUE,
          created_by INTEGER REFERENCES users(id),
          created_by_chat_id TEXT,
          claimed_by INTEGER REFERENCES users(id),
          claimed_chat_id TEXT,
          claimed_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE telegram_license_drops ADD COLUMN IF NOT EXISTS created_by_chat_id TEXT;
        ALTER TABLE telegram_license_drops ADD COLUMN IF NOT EXISTS claimed_chat_id TEXT;
        ALTER TABLE telegram_license_drops ALTER COLUMN created_by DROP NOT NULL;
        CREATE INDEX IF NOT EXISTS telegram_license_drops_available_idx
          ON telegram_license_drops (id) WHERE claimed_by IS NULL;
        CREATE TABLE IF NOT EXISTS telegram_license_claims (
          id BIGSERIAL PRIMARY KEY,
          chat_id TEXT NOT NULL,
          user_id INTEGER REFERENCES users(id),
          drop_id BIGINT NOT NULL UNIQUE REFERENCES telegram_license_drops(id),
          chat_referral_bonus_id BIGINT,
          claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE telegram_license_claims ADD COLUMN IF NOT EXISTS chat_id TEXT;
        ALTER TABLE telegram_license_claims ALTER COLUMN user_id DROP NOT NULL;
        ALTER TABLE telegram_license_claims ADD COLUMN IF NOT EXISTS chat_referral_bonus_id BIGINT;
        CREATE INDEX IF NOT EXISTS telegram_license_claims_chat_hour_idx
          ON telegram_license_claims (chat_id, claimed_at);
        CREATE TABLE IF NOT EXISTS telegram_chat_members (
          chat_id TEXT PRIMARY KEY,
          telegram_username TEXT,
          name_active BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE telegram_chat_members ADD COLUMN IF NOT EXISTS name_active BOOLEAN NOT NULL DEFAULT FALSE;
        CREATE TABLE IF NOT EXISTS telegram_chat_referrals (
          id BIGSERIAL PRIMARY KEY,
          referrer_chat_id TEXT NOT NULL,
          referred_chat_id TEXT NOT NULL UNIQUE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS telegram_chat_referral_bonuses (
          id BIGSERIAL PRIMARY KEY,
          referrer_chat_id TEXT NOT NULL,
          referral_id BIGINT NOT NULL UNIQUE REFERENCES telegram_chat_referrals(id),
          uses_remaining INTEGER NOT NULL DEFAULT 1,
          used_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE telegram_chat_referral_bonuses
          ADD COLUMN IF NOT EXISTS uses_remaining INTEGER NOT NULL DEFAULT 1;
        CREATE TABLE IF NOT EXISTS telegram_suspensions (
          chat_id TEXT PRIMARY KEY,
          suspended_until TIMESTAMPTZ NOT NULL
        );
      `);
    })().catch((err) => {
      dropSchemaPromise = null;
      throw err;
    });
  }
  await dropSchemaPromise;
}

async function registerMember(chatId: string, username: string | null, nameActive: boolean) {
  const existing = await pool.query("SELECT chat_id FROM telegram_chat_members WHERE chat_id = $1", [chatId]);
  await pool.query(
    `INSERT INTO telegram_chat_members (chat_id, telegram_username, name_active)
     VALUES ($1, $2, $3)
     ON CONFLICT (chat_id) DO UPDATE
     SET telegram_username = EXCLUDED.telegram_username,
         name_active = EXCLUDED.name_active`,
    [chatId, username, nameActive],
  );
  return existing.rows.length === 0;
}

async function confirmReferral(referrerChatId: string, referredChatId: string, bot: Bot, config: TelegramDropsConfig) {
  if (!config.referralsEnabled || config.referralBonusClaims <= 0) return;
  if (!referrerChatId || referrerChatId === referredChatId) return;
  const referrer = await pool.query("SELECT chat_id FROM telegram_chat_members WHERE chat_id = $1", [referrerChatId]);
  if (!referrer.rows[0]) return;

  const referral = await pool.query(
    `INSERT INTO telegram_chat_referrals (referrer_chat_id, referred_chat_id)
     VALUES ($1, $2) ON CONFLICT (referred_chat_id) DO NOTHING RETURNING id`,
    [referrerChatId, referredChatId],
  );
  if (!referral.rows[0]) return;
  await pool.query(
    `INSERT INTO telegram_chat_referral_bonuses (referrer_chat_id, referral_id, uses_remaining)
     VALUES ($1, $2, $3) ON CONFLICT (referral_id) DO NOTHING`,
    [referrerChatId, referral.rows[0].id, config.referralBonusClaims],
  );
  await bot.api.sendMessage(
    referrerChatId,
    `🎉 Referral confirmed! Your friend started the bot, so you received *${config.referralBonusClaims}* extra drop claim${config.referralBonusClaims === 1 ? "" : "s"}.`,
    MD,
  ).catch(() => {});
}

async function claimDrop(chatId: string, config: TelegramDropsConfig) {
  const windowHours = Math.max(1, config.claimWindowHours);
  const claimLimit = Math.max(1, config.claimLimitPerWindow);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`license-claim:${chatId}`]);
    const usedResult = await client.query(
      `SELECT COUNT(*)::int AS count FROM telegram_license_claims
       WHERE chat_id = $1 AND claimed_at >= NOW() - ($2::int * INTERVAL '1 hour')`,
      [chatId, windowHours],
    );
    const used = Number(usedResult.rows[0]?.count ?? 0);
    const bonusResult = config.referralsEnabled
      ? await client.query(
          `SELECT COALESCE(SUM(uses_remaining), 0)::int AS count FROM telegram_chat_referral_bonuses
           WHERE referrer_chat_id = $1 AND used_at IS NULL AND uses_remaining > 0`,
          [chatId],
        )
      : { rows: [{ count: 0 }] };
    const bonusRemaining = Number(bonusResult.rows[0]?.count ?? 0);
    const allowance = claimLimit + bonusRemaining;
    if (used >= allowance) {
      await client.query("COMMIT");
      return { ok: false as const, reason: "limit" as const };
    }

    const drop = await client.query(
      `SELECT id, license_key FROM telegram_license_drops
       WHERE claimed_by IS NULL AND claimed_chat_id IS NULL
       ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!drop.rows[0]) {
      await client.query("COMMIT");
      return { ok: false as const, reason: "empty" as const };
    }

    let bonusId: number | null = null;
    if (used >= claimLimit) {
      const bonus = await client.query(
        `SELECT id, uses_remaining FROM telegram_chat_referral_bonuses
         WHERE referrer_chat_id = $1 AND used_at IS NULL AND uses_remaining > 0
         ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [chatId],
      );
      if (!bonus.rows[0]) {
        await client.query("COMMIT");
        return { ok: false as const, reason: "limit" as const };
      }
      bonusId = bonus.rows[0].id;
      const nextRemaining = Math.max(0, Number(bonus.rows[0].uses_remaining ?? 1) - 1);
      await client.query(
        `UPDATE telegram_chat_referral_bonuses
         SET uses_remaining = $1, used_at = CASE WHEN $1 <= 0 THEN NOW() ELSE NULL END
         WHERE id = $2`,
        [nextRemaining, bonusId],
      );
    }

    await client.query(
      `UPDATE telegram_license_drops
       SET claimed_by = NULL, claimed_chat_id = $1, claimed_at = NOW()
       WHERE id = $2`,
      [chatId, drop.rows[0].id],
    );
    await client.query(
      `INSERT INTO telegram_license_claims (chat_id, user_id, drop_id, chat_referral_bonus_id)
       VALUES ($1, NULL, $2, $3)`,
      [chatId, drop.rows[0].id, bonusId],
    );
    const availableAfterRes = await client.query(
      `SELECT COUNT(*)::int AS count FROM telegram_license_drops WHERE claimed_by IS NULL AND claimed_chat_id IS NULL`,
    );
    const availableAfter = Number(availableAfterRes.rows[0]?.count ?? 0);
    await client.query("COMMIT");
    return {
      ok: true as const,
      licenseKey: drop.rows[0].license_key,
      remaining: Math.max(0, allowance - used - 1),
      availableAfter,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getClaimStatus(chatId: string, config: TelegramDropsConfig) {
  const windowHours = Math.max(1, config.claimWindowHours);
  const claimLimit = Math.max(1, config.claimLimitPerWindow);
  const usedResult = await pool.query(
    `SELECT COUNT(*)::int AS count FROM telegram_license_claims
     WHERE chat_id = $1 AND claimed_at >= NOW() - ($2::int * INTERVAL '1 hour')`,
    [chatId, windowHours],
  );
  const bonusResult = config.referralsEnabled
    ? await pool.query(
        `SELECT COALESCE(SUM(uses_remaining), 0)::int AS count FROM telegram_chat_referral_bonuses
         WHERE referrer_chat_id = $1 AND used_at IS NULL AND uses_remaining > 0`,
        [chatId],
      )
    : { rows: [{ count: 0 }] };
  const allowance = claimLimit + Number(bonusResult.rows[0]?.count ?? 0);
  return { used: Number(usedResult.rows[0]?.count ?? 0), allowance };
}

async function sendStatus(ctx: Context) {
  const config = await getTelegramDropsConfig();
  const chatId = getChatId(ctx);
  const claims = await getClaimStatus(chatId, config);
  const stock = await pool.query(
    "SELECT COUNT(*)::int AS count FROM telegram_license_drops WHERE claimed_by IS NULL AND claimed_chat_id IS NULL",
  );
  const suspension = await pool.query(
    "SELECT suspended_until FROM telegram_suspensions WHERE chat_id = $1 AND suspended_until > NOW()",
    [chatId],
  );
  const suspendedUntil = suspension.rows[0]?.suspended_until
    ? new Date(suspension.rows[0].suspended_until)
    : null;
  const hasRequiredName = checkMemberName(ctx, config);
  const access = getClaimAccess({ hasRequiredName, suspendedUntil });
  const keyword = getEffectiveNameKeyword(config);
  const accessLine = access.allowed
    ? "✅ Active"
    : access.reason === "suspended"
      ? `⛔ Suspended until *${suspendedUntil?.toISOString().replace(".000Z", " UTC")}*`
      : `⚠️ Add *${keyword}* to your first or last name`;

  await ctx.reply(
    `👤 *Drop claim status*\n\n` +
    `Access: ${accessLine}\n` +
    `Claims in the last ${config.claimWindowHours}h: *${claims.used}/${claims.allowance} used*\n` +
    `Claims remaining: *${Math.max(0, claims.allowance - claims.used)}*\n` +
    `Available drops: *${Number(stock.rows[0]?.count ?? 0)}*`,
    { ...MD, reply_markup: buildBotKeyboard(config) },
  );
}

async function sendClaim(ctx: Context) {
  const config = await getTelegramDropsConfig();
  if (!config.dropsEnabled) {
    await ctx.reply("📭 Drop claims are currently paused by an administrator.", {
      ...MD,
      reply_markup: buildBotKeyboard(config),
    });
    return;
  }

  const chatId = getChatId(ctx);
  const suspension = await pool.query(
    "SELECT suspended_until FROM telegram_suspensions WHERE chat_id = $1 AND suspended_until > NOW()",
    [chatId],
  );
  const suspendedUntil = suspension.rows[0]?.suspended_until
    ? new Date(suspension.rows[0].suspended_until)
    : null;
  const hasRequiredName = checkMemberName(ctx, config);
  const access = getClaimAccess({ hasRequiredName, suspendedUntil });
  const keyword = getEffectiveNameKeyword(config);
  if (!access.allowed) {
    await ctx.reply(
      access.reason === "suspended"
        ? `⛔ Your drop-claim access is suspended until *${suspendedUntil?.toISOString().replace(".000Z", " UTC")}*.`
        : `⚠️ Add *${keyword}* to your Telegram first or last name, then try /claim again.`,
      { ...MD, reply_markup: buildBotKeyboard(config) },
    );
    return;
  }

  const result = await claimDrop(chatId, config);
  const templateVars = {
    brandName: config.brandName,
    keyword,
    claimLimit: config.claimLimitPerWindow,
    windowHours: config.claimWindowHours,
    dailyReward: formatCents(config.dailyRewardCents),
    referralBonus: formatCents(config.dailyReferralStartBonusCents),
  };

  if (!result.ok) {
    const msg = result.reason === "empty"
      ? renderTelegramTemplate(config.emptyDropsMessage, templateVars)
      : renderTelegramTemplate(config.limitReachedMessage, templateVars);
    await ctx.reply(msg, { ...MD, reply_markup: buildBotKeyboard(config) });
    return;
  }

  const header = renderTelegramTemplate(config.dropDeliveryHeader, {
    ...templateVars,
    remaining: result.remaining,
    availableCount: result.availableAfter,
  });
  const footer = renderTelegramTemplate(config.dropDeliveryFooter, {
    ...templateVars,
    remaining: result.remaining,
    availableCount: result.availableAfter,
  });
  const body = footer ? `${header}\n\n${result.licenseKey}\n\n${footer}` : `${header}\n\n${result.licenseKey}`;
  await ctx.reply(body, { ...MD, reply_markup: buildBotKeyboard(config) });

  if (config.postClaimNoticeToChannel && getEffectiveChannelId(config)) {
    const notice = renderTelegramTemplate(config.claimNoticeTemplate, {
      ...templateVars,
      availableCount: result.availableAfter,
      remaining: result.remaining,
    });
    void postToDropsChannel({ message: notice, silent: true }).catch(() => {});
  }
}

async function handleNameState(ctx: Context, config: TelegramDropsConfig) {
  const chatId = getChatId(ctx);
  if (!chatId || !config.requireNameKeyword) return;
  const keyword = getEffectiveNameKeyword(config);
  const nowHas = hasRequiredTelegramName(ctx.from?.first_name, ctx.from?.last_name, keyword);
  const current = await pool.query("SELECT name_active FROM telegram_chat_members WHERE chat_id = $1", [chatId]);
  await pool.query(
    `INSERT INTO telegram_chat_members (chat_id, telegram_username, name_active)
     VALUES ($1, $2, $3)
     ON CONFLICT (chat_id) DO UPDATE
     SET telegram_username = EXCLUDED.telegram_username,
         name_active = EXCLUDED.name_active`,
    [chatId, ctx.from?.username ?? null, nowHas],
  );
  const hadBefore = current.rows[0]?.name_active === true;
  if (nowHas && !hadBefore) {
    await ctx.reply(`✅ Your name is active. You can now claim drops with /claim.\n\nKeep *${keyword}* in your name.`, MD);
  } else if (!nowHas && hadBefore && config.suspensionDays > 0) {
    await pool.query(
      `INSERT INTO telegram_suspensions (chat_id, suspended_until)
       VALUES ($1, NOW() + ($2::int * INTERVAL '1 day'))
       ON CONFLICT (chat_id) DO UPDATE SET suspended_until = EXCLUDED.suspended_until`,
      [chatId, config.suspensionDays],
    );
    await ctx.reply(
      `⚠️ *${keyword}* was removed from your name. Drop access is suspended for ${config.suspensionDays} day${config.suspensionDays === 1 ? "" : "s"}.`,
      MD,
    );
  }
}

async function uploadDrops(ctx: Context, bot: Bot, token: string) {
  const config = await getTelegramDropsConfig();
  const chatId = getChatId(ctx);
  if (!getEffectiveAdminIdSet(config).has(chatId)) {
    await ctx.reply("❌ Only authorized bot administrators can upload drops.", MD);
    return;
  }
  const document = (ctx.message as any)?.document;
  const fileName = String(document?.file_name ?? "").toLowerCase();
  if (!document || !/\.(txt|csv)$/.test(fileName)) {
    await ctx.reply("❌ Upload a .txt or .csv file with one drop per line.", MD);
    return;
  }
  if (Number(document.file_size ?? 0) > MAX_LICENSE_FILE_BYTES) {
    await ctx.reply("❌ Credit files must be 5 MB or smaller.", MD);
    return;
  }
  try {
    const file = await bot.api.getFile(document.file_id);
    if (!file.file_path) throw new Error("Telegram did not provide a file path.");
    const response = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
    if (!response.ok) throw new Error("Could not download the uploaded file.");
    const keys = parseLicenseKeyFile(await response.text());
    const result = await pool.query(
      `INSERT INTO telegram_license_drops (license_key, created_by_chat_id)
       SELECT DISTINCT value, $2 FROM unnest($1::text[]) AS input(value)
       ON CONFLICT (license_key) DO NOTHING RETURNING id`,
      [keys, chatId],
    );
    const addedCount = result.rowCount ?? 0;
    const stockRes = await pool.query(
      `SELECT COUNT(*)::int AS count FROM telegram_license_drops WHERE claimed_by IS NULL AND claimed_chat_id IS NULL`,
    );
    const availableCount = Number(stockRes.rows[0]?.count ?? 0);
    await ctx.reply(
      `✅ Drop inventory updated.\n\nAdded: *${addedCount}*\nSkipped duplicates: ${keys.length - addedCount}\nAvailable stock: *${availableCount}*`,
      MD,
    );
    if (addedCount > 0) {
      await autoPostRestockAnnouncement(addedCount, availableCount);
    }
  } catch (error: any) {
    console.error("[telegram] free-credit upload failed:", error?.message ?? error);
    await ctx.reply(`❌ Upload failed: ${error?.message ?? "Invalid credit file"}`);
  }
}

function registerDropHandlers(bot: Bot, token: string) {
  const schemaReady = Promise.all([ensureDropSchema(), ensureTelegramReferralSchema()]).catch((error) => {
    console.error("[telegram] free-credit schema setup failed:", error);
  });
  bot.use(async (_ctx, next) => {
    await schemaReady;
    return next();
  });
  bot.use(async (ctx, next) => {
    const config = await getTelegramDropsConfig();
    if (!(await requiredChannelGate(ctx, bot, config))) return;
    return next();
  });
  bot.use(async (ctx, next) => {
    const config = await getTelegramDropsConfig();
    const groupId = getEffectiveGroupId(config);
    const userId = ctx.from?.id;
    const text = (ctx.message as { text?: string } | undefined)?.text ?? "";
    const callback = ctx.callbackQuery?.data ?? "";
    const dailyFlow = text.startsWith("/start") || text.startsWith("/daily") || text.startsWith("/link") ||
      callback.startsWith("daily_") || callback.startsWith("required_channel_");
    if (dailyFlow || !config.requireGroupMembership || !groupId || !userId) return next();
    try {
      const member = await ctx.api.getChatMember(groupId, userId);
      if (["creator", "administrator", "member", "restricted"].includes(member.status)) return next();
      await ctx.reply(`🔒 Join the group before using the drops bot.\n\n👉 ${config.requiredGroupUrl || getEffectiveChannelUrl(config)}`);
    } catch (error: any) {
      console.error("[telegram] group membership check failed:", error?.message ?? error);
      await ctx.reply(`🔒 Join the group before using the drops bot.\n\n👉 ${config.requiredGroupUrl || getEffectiveChannelUrl(config)}`);
    }
  });
  bot.use(async (ctx, next) => {
    const messageText = (ctx.message as { text?: string } | undefined)?.text ?? "";
    if (messageText.startsWith("/start")) return next();
    const config = await getTelegramDropsConfig();
    handleNameState(ctx, config).catch((error) => console.error("[telegram] name check failed:", error?.message ?? error));
    return next();
  });

  bot.command("start", async (ctx) => {
    const config = await getTelegramDropsConfig();
    const chatId = getChatId(ctx);
    const keyword = getEffectiveNameKeyword(config);
    const isNew = await registerMember(chatId, ctx.from?.username ?? null, checkMemberName(ctx, config));
    const match = getMatch(ctx);
    if (isNew && match.startsWith("ref_")) {
      await confirmReferral(match.slice(4).trim(), chatId, bot, config);
    }
    if (match.startsWith("daily_") && config.referralsEnabled) {
      const referrerChatId = match.slice(6).trim();
      if (isNew && /^\d+$/.test(referrerChatId) && referrerChatId !== chatId) {
        const referral = await pool.query(
          `INSERT INTO telegram_daily_reward_referrals
             (referrer_chat_id, referred_chat_id, start_bonus_eligible)
           VALUES ($1, $2, TRUE)
           ON CONFLICT (referred_chat_id) DO NOTHING
           RETURNING id`,
          [referrerChatId, chatId],
        );
        if (referral.rowCount && config.dailyReferralStartBonusCents > 0) {
          try {
            await payPendingDailyReferralStartBonuses(referrerChatId, pool, config.dailyReferralStartBonusCents);
          } catch (error) {
            console.error("[telegram] referral start bonus payout failed:", error);
          }
        }
      }
    }
    if (match.startsWith("link_")) {
      await linkDailyRewards(ctx, match.slice("link_".length));
      return;
    }
    if (match === "claim") {
      await sendClaim(ctx);
      return;
    }
    const welcomeText = renderTelegramTemplate(config.welcomeMessage, {
      brandName: config.brandName,
      keyword,
      claimLimit: config.claimLimitPerWindow,
      windowHours: config.claimWindowHours,
      dailyReward: formatCents(config.dailyRewardCents),
      referralBonus: formatCents(config.dailyReferralStartBonusCents),
    });
    await ctx.reply(welcomeText, { ...MD, reply_markup: buildBotKeyboard(config) });
  });

  bot.command("link", (ctx) => linkDailyRewards(ctx));
  bot.command("daily", (ctx) => claimDailyReward(ctx));
  bot.command("dailyref", async (ctx) => {
    const config = await getTelegramDropsConfig();
    if (!config.referralsEnabled) {
      await ctx.reply("Referrals are currently disabled.");
      return;
    }
    const keyword = getEffectiveNameKeyword(config);
    if (ctx.chat?.type !== "private") {
      await ctx.reply("Request your referral link in a private chat with the bot.");
      return;
    }
    if (!checkMemberName(ctx, config)) {
      await ctx.reply(`Keep ${keyword} in your first or last name before sharing a reward link.`);
      return;
    }
    const chatId = getChatId(ctx);
    if (config.dailyReferralStartBonusCents > 0) {
      try {
        await payPendingDailyReferralStartBonuses(chatId, pool, config.dailyReferralStartBonusCents);
      } catch (error) {
        console.error("[telegram] pending referral bonus payout failed:", error);
      }
    }
    const info = await bot.api.getMe();
    await ctx.reply(
      `⭐ Share this referral link. You earn ${formatCents(config.dailyReferralStartBonusCents)} once for each new user who starts the bot through it:\nhttps://t.me/${info.username}?start=daily_${chatId}\n\n` +
      `You can share before linking your account, but link your ${config.brandName} account to receive payouts in your balance. Your friend can also earn an extra ${formatCents(config.dailyReferralExtraCents)} per qualifying day.`,
    );
  });

  bot.callbackQuery("daily_reward", async (ctx) => {
    await ctx.answerCallbackQuery();
    await claimDailyReward(ctx);
  });

  bot.callbackQuery("daily_referrals", async (ctx) => {
    await ctx.answerCallbackQuery();
    const config = await getTelegramDropsConfig();
    if (!config.referralsEnabled) {
      await ctx.reply("Referrals are currently disabled.");
      return;
    }
    const keyword = getEffectiveNameKeyword(config);
    if (ctx.chat?.type !== "private") {
      await ctx.reply("Request your referral link in a private chat with the bot.");
      return;
    }
    if (!checkMemberName(ctx, config)) {
      await ctx.reply(`Keep ${keyword} in your Telegram first or last name before sharing your link.`);
      return;
    }
    const chatId = getChatId(ctx);
    if (config.dailyReferralStartBonusCents > 0) {
      try {
        await payPendingDailyReferralStartBonuses(chatId, pool, config.dailyReferralStartBonusCents);
      } catch (error) {
        console.error("[telegram] pending referral bonus payout failed:", error);
      }
    }
    const info = await bot.api.getMe();
    await ctx.reply(
      `⭐ Earn ${formatCents(config.dailyReferralStartBonusCents)} once for each new user who starts the bot through your referral link:\n` +
      `https://t.me/${info.username}?start=daily_${chatId}\n\n` +
      `You can share this before linking. To receive payouts, open ${config.brandName} → Profile → Link Telegram Account → Generate Telegram link code, then send /link CODE to this bot in a private chat.\n\n` +
      `Your friend can earn an extra ${formatCents(config.dailyReferralExtraCents)} per qualifying day.`,
    );
  });

  bot.callbackQuery("required_channel_check", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply("✅ Channel membership confirmed. Send /start or use any bot command.");
  });
  bot.command("claim", sendClaim);
  bot.command("status", sendStatus);
  bot.callbackQuery("claim_reward", async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendClaim(ctx);
  });
  bot.callbackQuery("account_status", async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendStatus(ctx);
  });
  bot.command("ref", async (ctx) => {
    const config = await getTelegramDropsConfig();
    if (!config.referralsEnabled) {
      await ctx.reply("Referrals are currently disabled.");
      return;
    }
    const chatId = getChatId(ctx);
    await registerMember(chatId, ctx.from?.username ?? null, checkMemberName(ctx, config));
    const info = await bot.api.getMe();
    await ctx.reply(`🔗 Your drop referral link:\nhttps://t.me/${info.username}?start=ref_${chatId}`);
  });
  bot.on("message:document", async (ctx) => {
    await uploadDrops(ctx, bot, token);
  });
  bot.command("help", async (ctx) => {
    const config = await getTelegramDropsConfig();
    await ctx.reply(
      `*${config.brandName} Bot Help*\n\n` +
      `*Link your account for daily rewards:*\n` +
      `On ${config.brandName} open Profile → Link Telegram Account → Generate Telegram link code. Then send /link CODE to this bot in a private chat.\n\n` +
      `*Daily rewards:*\n` +
      `/daily — check today's reward (${formatCents(config.dailyRewardCents)})\n` +
      `/dailyref — get your referral link (${formatCents(config.dailyReferralStartBonusCents)} per new user)\n\n` +
      `*Drops:*\n` +
      `/claim — claim up to ${config.claimLimitPerWindow} drop(s) every ${config.claimWindowHours}h\n` +
      `/status — view drop status\n` +
      `/ref — get a drop referral link\n\n` +
      `Admins can upload a .txt or .csv file with one drop per line.`,
      { ...MD, reply_markup: buildBotKeyboard(config) },
    );
  });
  bot.catch((error) => console.error("[telegram] free-credit bot error:", error.error));
}

export function createTelegramBot() {
  const token = getTelegramToken();
  if (!token) {
    log("Telegram bot token not set — bot disabled", "telegram");
    return null;
  }
  const bot = new Bot(token);
  registerDropHandlers(bot, token);
  return bot;
}

export function startTelegramBot() {
  const bot = createTelegramBot();
  if (!bot) return null;
  void getTelegramDropsConfig()
    .then((config) =>
      bot.api.setMyCommands([
        { command: "start", description: `Open the ${config.brandName} Drops menu` },
        { command: "daily", description: `Check today's automatic ${config.brandName} reward` },
        { command: "dailyref", description: `Earn ${formatCents(config.dailyReferralStartBonusCents)} per referral` },
        { command: "link", description: "Link your account with a code from website Profile" },
        { command: "claim", description: "Claim drops" },
        { command: "status", description: "View credit status" },
        { command: "ref", description: "Get a referral link" },
        { command: "help", description: "Show bot help" },
      ]),
    )
    .catch((error) => console.error("[telegram] command menu setup failed:", error?.message ?? error));
  bot.start({
    onStart: () => log("Telegram free-credit bot started (long polling)", "telegram"),
  }).catch((error) => {
    console.error("[telegram] free-credit bot failed to start:", error);
  });
  startDailyRewardSweeper(bot);
  return bot;
}
