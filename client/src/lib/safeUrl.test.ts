import assert from "node:assert/strict";
import test from "node:test";
import { formatOrdersToCsv } from "./order-csv.js";
import { getSafeHref, getSafeImageSrc, getSafeTelegramUsername } from "./safeUrl.js";

test("getSafeHref permits safe links and blocks scriptable or protocol-relative URLs", () => {
  assert.equal(getSafeHref("https://example.com/path?a=1"), "https://example.com/path?a=1");
  assert.equal(getSafeHref("http://localhost:3000/cards"), "http://localhost:3000/cards");
  assert.equal(getSafeHref("/orders?tab=all"), "/orders?tab=all");

  assert.equal(getSafeHref("tg://resolve?domain=foxycards", { allowTelegramScheme: true }), "tg://resolve?domain=foxycards");
  assert.equal(getSafeHref("tg://resolve?domain=foxycards"), null);

  assert.equal(getSafeHref("javascript:alert(1)"), null);
  assert.equal(getSafeHref("  JAVASCRIPT:alert(document.cookie)  "), null);
  assert.equal(getSafeHref("vbscript:msgbox(1)"), null);
  assert.equal(getSafeHref("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(getSafeHref("//evil.example/steal"), null);
  assert.equal(getSafeHref("/relative", { allowRelative: false }), null);
});

test("getSafeImageSrc permits safe image URLs and restricts data previews to safe raster types", () => {
  assert.equal(getSafeImageSrc("/api/images/abc123.png"), "/api/images/abc123.png");
  assert.equal(getSafeImageSrc("https://cdn.example.com/logo.webp"), "https://cdn.example.com/logo.webp");

  assert.equal(getSafeImageSrc("javascript:alert(1)"), null);
  assert.equal(getSafeImageSrc("//evil.example/pixel.png"), null);
  assert.equal(getSafeImageSrc("data:image/svg+xml;base64,PHN2Zz4=", true), null);

  const validPng = "data:image/png;base64,iVBORw0KGgo=";
  assert.equal(getSafeImageSrc(validPng, false), null);
  assert.equal(getSafeImageSrc(validPng, true), validPng);
});

test("getSafeTelegramUsername strips @ prefixes and unsafe characters", () => {
  assert.equal(getSafeTelegramUsername("@FoxyCards_Bot"), "FoxyCards_Bot");
  assert.equal(getSafeTelegramUsername("user/../../evil?x=1"), "userevilx1");
  assert.equal(getSafeTelegramUsername(null), "");
});

test("formatOrdersToCsv prefixes formula-triggering characters", () => {
  const csv = formatOrdersToCsv([
    {
      orderId: "=2+2",
      createdAt: "2026-10-30T01:00:00.000Z",
      status: "fulfilled",
      total: 500,
      paymentMethod: "+Wallet",
      deliveryContent: "@payload",
      items: [],
    },
  ]);

  const lines = csv.trim().split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith("'=2+2"));
  assert.ok(lines[1].includes("'+Wallet"));
  assert.ok(lines[1].includes("'@payload"));
});
