import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TELEGRAM_JOIN_URL,
  getDefaultTelegramDropsConfig,
  normalizeLegacyTelegramUrls,
  renderTelegramTemplate,
  telegramDropsConfigSchema,
  toPublicTelegramDropsConfig,
} from "./telegram-drops-config.js";
import { hasRequiredTelegramName } from "./telegram-name-policy.js";

test("telegramDropsConfigSchema validates defaults and normalizes botUsername", () => {
  const defaults = getDefaultTelegramDropsConfig();
  const parsed = telegramDropsConfigSchema.parse({
    ...defaults,
    botUsername: "@CustomDropsBot",
    claimLimitPerWindow: 3,
    claimWindowHours: 12,
    dailyRewardCents: 250,
    customButtons: [{ label: "Shop", url: "https://example.com" }],
  });

  assert.equal(parsed.botUsername, "CustomDropsBot");
  assert.equal(parsed.claimLimitPerWindow, 3);
  assert.equal(parsed.claimWindowHours, 12);
  assert.equal(parsed.dailyRewardCents, 250);
  assert.equal(parsed.customButtons.length, 1);
});

test("telegramDropsConfigSchema rejects invalid custom button URLs", () => {
  const defaults = getDefaultTelegramDropsConfig();
  assert.throws(() =>
    telegramDropsConfigSchema.parse({
      ...defaults,
      customButtons: [{ label: "Bad", url: "javascript:alert(1)" }],
    }),
  );
});

test("renderTelegramTemplate substitutes placeholders cleanly", () => {
  const out = renderTelegramTemplate(
    "Added {addedCount} drop(s) to {brandName}. Keyword: {keyword}. Stock: {availableCount}",
    {
      addedCount: 5,
      brandName: "FoxyCards",
      keyword: "FoxyCardsVIP",
      availableCount: 42,
    },
  );
  assert.equal(out, "Added 5 drop(s) to FoxyCards. Keyword: FoxyCardsVIP. Stock: 42");
});

test("hasRequiredTelegramName supports customized keyword while preserving default", () => {
  assert.equal(hasRequiredTelegramName("John AnonymousRoad.cc", ""), true);
  assert.equal(hasRequiredTelegramName("John FoxyCards", "", "FoxyCards"), true);
  assert.equal(hasRequiredTelegramName("John", "VIP", "FoxyCards"), false);
  assert.equal(hasRequiredTelegramName("John", "VIP", ""), true);
});

test("toPublicTelegramDropsConfig strips private channel IDs and admin IDs", () => {
  const defaults = getDefaultTelegramDropsConfig();
  const publicCfg = toPublicTelegramDropsConfig({
    ...defaults,
    requiredChannelId: "-100999888777",
    channelAdminIds: "111222333",
  });
  assert.equal("requiredChannelId" in publicCfg, false);
  assert.equal("channelAdminIds" in publicCfg, false);
  assert.equal(publicCfg.brandName, defaults.brandName);
});

test("normalizeLegacyTelegramUrls migrates legacy invite links to the updated channel URL", () => {
  const defaults = getDefaultTelegramDropsConfig();
  assert.equal(DEFAULT_TELEGRAM_JOIN_URL, "https://t.me/+vjdwpaHo_oVlMDNh");
  const migrated = normalizeLegacyTelegramUrls({
    ...defaults,
    requiredChannelUrl: "https://t.me/+uh_mmVGlIZFjM2Ux",
    requiredGroupUrl: "https://t.me/+uh_mmVGlIZFjM2Ux",
    channelPostButtonUrl: "https://t.me/+uh_mmVGlIZFjM2Ux",
    customButtons: [{ label: "Join", url: "https://t.me/+uh_mmVGlIZFjM2Ux" }],
  });
  assert.equal(migrated.requiredChannelUrl, "https://t.me/+vjdwpaHo_oVlMDNh");
  assert.equal(migrated.requiredGroupUrl, "https://t.me/+vjdwpaHo_oVlMDNh");
  assert.equal(migrated.channelPostButtonUrl, "https://t.me/+vjdwpaHo_oVlMDNh");
  assert.equal(migrated.customButtons[0]?.url, "https://t.me/+vjdwpaHo_oVlMDNh");
});
