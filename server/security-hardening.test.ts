import assert from "node:assert/strict";
import test from "node:test";
import {
  authTokenMatchesUser,
  createAuthToken,
  isValidHttpHost,
  verifyAuthToken,
} from "./auth.js";
import { extractCatalogCardSummary, sanitizeMaskedPan } from "./card-catalog.js";
import { formatOrdersAsCsv } from "./order-export.js";
import {
  getDefaultTelegramDropsConfig,
  telegramDropsConfigSchema,
} from "./telegram-drops-config.js";

test("credential-bound auth tokens invalidate on password change or ban", () => {
  const token = createAuthToken(42, false, "hash-v1.salt");
  const parsed = verifyAuthToken(token);
  assert.ok(parsed);
  assert.equal(parsed.userId, 42);

  assert.equal(
    authTokenMatchesUser(parsed, { id: 42, password: "hash-v1.salt", isBanned: false }),
    true,
  );
  // Password reset / change must invalidate existing bearer tokens
  assert.equal(
    authTokenMatchesUser(parsed, { id: 42, password: "hash-v2.salt", isBanned: false }),
    false,
  );
  // Banning the user must invalidate existing bearer tokens
  assert.equal(
    authTokenMatchesUser(parsed, { id: 42, password: "hash-v1.salt", isBanned: true }),
    false,
  );
  // Tampered signature must fail verification
  const tampered = `${token.slice(0, -4)}0000`;
  assert.equal(verifyAuthToken(tampered), null);
});

test("isValidHttpHost accepts standard hostnames and rejects header injection payloads", () => {
  assert.equal(isValidHttpHost("localhost:3000"), true);
  assert.equal(isValidHttpHost("foxycards.example"), true);
  assert.equal(isValidHttpHost("sub.domain-1.org:8443"), true);

  assert.equal(isValidHttpHost(""), false);
  assert.equal(isValidHttpHost("evil.com/phish"), false);
  assert.equal(isValidHttpHost("good.com@evil.com"), false);
  assert.equal(isValidHttpHost("good.com\r\nX-Injected: 1"), false);
  assert.equal(isValidHttpHost("bad host"), false);
});

test("extractCatalogCardSummary and sanitizeMaskedPan withhold PAN, CVV, expiry, and PII", () => {
  const masked = sanitizeMaskedPan("4111222233334444");
  assert.equal(masked, "411122******4444");
  assert.equal(sanitizeMaskedPan(null, "555544******1111"), "555544******1111");
  assert.equal(sanitizeMaskedPan(""), "****");

  const summary = extractCatalogCardSummary(
    "4111222233334444",
    "John Doe | 123 Main St | Austin | TX | 78701 | john@example.com | 512-555-0199 | 04/12/1990 | 123-45-6789",
  );
  assert.equal(summary.bin, "411122");
  assert.equal(summary.city, "Austin");
  assert.equal(summary.state, "TX");
  assert.equal(summary.zip, "78701");
  assert.equal(summary.features.email, true);
  assert.equal(summary.features.phone, true);
  assert.equal(summary.features.name, true);
  assert.equal(summary.features.dob, true);
  assert.equal(summary.features.ssn, true);

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("4111222233334444"), false);
  assert.equal(serialized.includes("john@example.com"), false);
  assert.equal(serialized.includes("123-45-6789"), false);
  assert.equal(serialized.includes("John Doe"), false);
});

test("formatOrdersAsCsv neutralizes spreadsheet formula prefixes", () => {
  const csv = formatOrdersAsCsv([
    {
      orderId: "=CMD|'/C calc'!A0",
      createdAt: "2026-10-30T01:00:00.000Z",
      status: "+status",
      total: 1000,
      paymentMethod: "@Wallet",
      deliveryContent: "-1+1",
      items: [{ itemType: "product", productName: "=HYPERLINK(\"http://evil\")", quantity: 1, price: 1000 }],
    },
  ]);

  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith("'=CMD"));
  assert.ok(lines[1].includes("'+status"));
  assert.ok(lines[1].includes("'@Wallet"));
  assert.ok(lines[1].includes("'-1+1"));
});

test("telegramDropsConfigSchema blocks unsafe URLs and invalid bot usernames", () => {
  const defaults = getDefaultTelegramDropsConfig();

  assert.throws(() =>
    telegramDropsConfigSchema.parse({
      ...defaults,
      requiredChannelUrl: "javascript:alert(1)",
    }),
  );
  assert.throws(() =>
    telegramDropsConfigSchema.parse({
      ...defaults,
      channelPostButtonUrl: "data:text/html,<script>alert(1)</script>",
    }),
  );
  assert.throws(() =>
    telegramDropsConfigSchema.parse({
      ...defaults,
      botUsername: "bad bot/../../name",
    }),
  );
});
