import express, { type Express } from "express";
import { createServer, type Server } from "http";
import rateLimit from "express-rate-limit";
import { storage } from "./storage.js";
import { setupAuth, MIN_PASSWORD_LENGTH, passwordChangeLimiter, toPublicUser, revokeUserSessions, isValidHttpHost, isConfiguredAdminEmail } from "./auth.js";
import { extractCatalogCardSummary, sanitizeMaskedPan } from "./card-catalog.js";
import { api } from "../shared/routes.js";
import { z } from "zod";
import { scrypt, randomBytes, randomInt, timingSafeEqual, createHash } from "crypto";
import { createNowPaymentsPayment, getNowPaymentsCurrencies, getNowPaymentsPayment, mapNowPaymentsStatus, verifyNowPaymentsWebhook, DEFAULT_CRYPTO_CURRENCIES } from "./nowpayments.js";
import { settleCryptoPayment } from "./crypto-settlement.js";
import { hashPassword, comparePassword } from "./auth.js";
import { cryptoPayments, orders, orderItems, verifications, variants, userIps, users, mails, mailReads, discountCodes, transactions, stockItems, cards, cardBases, achs, products, vouchTokens, vouches, insertAnnouncementSchema } from "../shared/schema.js";
import { db, pool } from "./db.js";
import { eq, and, ne, desc, sql } from "drizzle-orm";
import { MAX_LICENSE_FILE_BYTES, parseLicenseKeyFile } from "./license-key-file.js";
import {
  autoPostRestockAnnouncement,
  ensureDropSchema,
  inspectDropsChannelStatus,
  postToDropsChannel,
} from "./telegram.js";
import {
  appendBroadcastHistory,
  getBroadcastHistory,
  getTelegramDropsConfig,
  renderTelegramTemplate,
  saveTelegramDropsConfig,
  toPublicTelegramDropsConfig,
} from "./telegram-drops-config.js";
import { ensureTelegramReferralSchema } from "./telegram-referrals.js";
import { formatOrdersAsText, formatOrdersAsCsv } from "./order-export.js";
import { authorizeAndVoidCard, getAuthorizeNetClientConfig, getAuthorizeNetConfig } from "./authorize-net.js";
import {
  approveVouch,
  bindVouchToken,
  createVouchToken,
  getRecentVouches,
  getTelegramBotUrl,
  getVouchStats,
  getVouchStatusesForOrders,
  rejectVouch,
  submitTelegramVouch,
  VouchError,
} from "./vouches.js";
import {
  GAME_REWARD_TIERS,
  awardGameTokens,
  calculateShopRewardPoints,
  calculateTokenPurchase,
  ensureGameTables,
  ensureUserGameTokensInitialized,
  getUserGameTokens,
} from "./game-tokens.js";
function isAdminOrWorker(req: any): boolean {
  const u = req.user as any;
  return req.isAuthenticated() && (u?.role === "admin" || u?.isWorker === true);
}

function requireAdmin(req: any, res: any, next: any) {
  if (!req.isAuthenticated?.() || req.user?.role !== "admin") {
    return res.status(403).json({ message: "Forbidden" });
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    res.on("finish", () => {
      console.info(`[security] admin action user=${req.user.id} method=${req.method} path=${req.path} status=${res.statusCode}`);
    });
  }
  next();
}

function requireInternalApi(req: any, res: any, next: any) {
  const configuredKey = process.env.SITE_API_KEY ?? process.env.APP_ENCRYPTION_KEY;
  const suppliedKey = String(req.get("x-site-api-key") ?? req.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "");
  if (!configuredKey || suppliedKey.length !== configuredKey.length ||
      !timingSafeEqual(Buffer.from(suppliedKey), Buffer.from(configuredKey))) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
}

function vouchErrorResponse(error: unknown, res: any) {
  if (error instanceof VouchError) {
    const status = error.code === "NOT_FOUND" ? 404
      : ["INVALID_TOKEN", "INELIGIBLE", "ALREADY_SUBMITTED", "DUPLICATE_IMAGE", "ALREADY_REVIEWED", "ORDER_REWARDED", "ALREADY_REWARDED"].includes(error.code) ? 409
      : 400;
    return res.status(status).json({ message: error.message, code: error.code });
  }
  console.error("[vouch] request failed:", error instanceof Error ? error.message : error);
  return res.status(500).json({ message: "Unable to process the vouch right now." });
}

// BIN lookup cache + throttle queue (binlist.net = ~10 req/min free tier)
const binCache = new Map<string, any>();
const binQueue: Array<{ bin: string; resolve: (v: any) => void }> = [];
let binQueueRunning = false;
function processBinQueue() {
  if (binQueueRunning || binQueue.length === 0) return;
  binQueueRunning = true;
  const { bin, resolve } = binQueue.shift()!;
  fetch(`https://lookup.binlist.net/${bin}`, { headers: { "Accept-Version": "3" } })
    .then(async r => {
      if (!r.ok) { resolve({ bin }); return; }
      const data = await r.json() as any;
      const result = {
        bin,
        bank: data.bank?.name ?? null,
        scheme: data.scheme ?? null,
        type: data.type ?? null,
        brand: data.brand ?? null,
        country: data.country?.name ?? null,
        countryCode: data.country?.alpha2 ?? null,
      };
      binCache.set(bin, result);
      resolve(result);
    })
    .catch(() => resolve({ bin }))
    .finally(() => {
      setTimeout(() => { binQueueRunning = false; processBinQueue(); }, 700);
    });
}
function lookupBin(bin: string): Promise<any> {
  if (binCache.has(bin)) return Promise.resolve(binCache.get(bin));
  return new Promise(resolve => { binQueue.push({ bin, resolve }); processBinQueue(); });
}

const gameLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { message: "Too many game requests. Slow down." },
  standardHeaders: true,
  legacyHeaders: false,
});

const walletLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { message: "Too many wallet requests. Slow down." },
  standardHeaders: true,
  legacyHeaders: false,
});

const checkoutLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 25,
  message: { message: "Too many purchase requests. Slow down." },
  standardHeaders: true,
  legacyHeaders: false,
});

const vouchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { message: "Too many vouch link requests. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: { message: "Too many requests. Please slow down." },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => !req.path.startsWith("/api"),
});

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 180,
  message: { message: "Too many administrative requests. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

function parsePositiveId(raw: unknown): number | null {
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 1 ? num : null;
}

function sanitizeImageOrLinkUrl(raw: unknown, allowRelativePath = false): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > 2048) return null;
  if (allowRelativePath && trimmed.startsWith("/api/images/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? trimmed : null;
  } catch {
    return null;
  }
}

function resolvePublicBaseUrl(req: any): string {
  const configured = (process.env.PUBLIC_APP_URL ?? process.env.APP_URL ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL ?? "").trim();
  if (process.env.VERCEL && isValidHttpHost(vercelHost)) {
    return `https://${vercelHost}`;
  }
  const hostHeader = req.get?.("host");
  if (process.env.NODE_ENV !== "production" && isValidHttpHost(hostHeader)) {
    const protocol = req.protocol === "https" ? "https" : "http";
    return `${protocol}://${hostHeader.trim()}`;
  }
  throw new Error("Server public URL is not configured.");
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const imageSignatures: Array<{ mimeType: string; extension: string; matches: (data: Buffer) => boolean }> = [
  { mimeType: "image/png", extension: "png", matches: (data) => data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mimeType: "image/jpeg", extension: "jpg", matches: (data) => data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff },
  { mimeType: "image/webp", extension: "webp", matches: (data) => data.length >= 12 && data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP" },
];

function validateImageUpload(data: unknown) {
  if (typeof data !== "string" || data.length === 0) return null;
  const base64 = data.replace(/^data:[^;]+;base64,/, "");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) return null;
  const matched = imageSignatures.find((image) => image.matches(buffer));
  if (!matched) return null;
  return { data: buffer.toString("base64"), ...matched };
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  app.set('etag', false);
  app.use('/api', apiLimiter);
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    next();
  });

  // Auth setup (handles /api/login, /api/register, /api/logout, /api/user)
  setupAuth(app);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS product_reviews (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      order_item_id INTEGER NOT NULL UNIQUE REFERENCES order_items(id),
      title TEXT NOT NULL,
      seller_name TEXT NOT NULL,
      item_type TEXT NOT NULL,
      content TEXT NOT NULL,
      image_id INTEGER NOT NULL REFERENCES uploaded_images(id),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied')),
      admin_note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMP,
      credit_awarded_at TIMESTAMP
    );
    ALTER TABLE product_reviews ADD COLUMN IF NOT EXISTS credit_awarded_at TIMESTAMP;
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS ach_id INTEGER REFERENCES achs(id);
    CREATE TABLE IF NOT EXISTS buy_for_you_requests (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      category TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      site_url TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      CONSTRAINT buy_for_you_requests_category_check CHECK (category IN ('food','weed','facebook'))
    );
    ALTER TABLE buy_for_you_requests ADD COLUMN IF NOT EXISTS site_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE buy_for_you_requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP;
    ALTER TABLE buy_for_you_requests ADD COLUMN IF NOT EXISTS charged_amount INTEGER;
    ALTER TABLE buy_for_you_requests DROP CONSTRAINT IF EXISTS buy_for_you_requests_category_check;
    ALTER TABLE buy_for_you_requests ADD CONSTRAINT buy_for_you_requests_category_check CHECK (category IN ('food','weed','facebook'));
    CREATE TABLE IF NOT EXISTS buy_for_you_messages (
      id SERIAL PRIMARY KEY,
      request_id INTEGER NOT NULL REFERENCES buy_for_you_requests(id),
      sender_role TEXT NOT NULL CHECK (sender_role IN ('user','admin')),
      message TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  app.get("/api/buy-for-you", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const result = await db.execute(sql`SELECT id, category, customer_name AS "customerName", email, phone, address, site_url AS "siteUrl",
      created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"
      FROM buy_for_you_requests WHERE user_id=${(req.user as any).id} ORDER BY updated_at DESC`);
    res.json((result as any).rows);
  });
  app.post("/api/buy-for-you/chat", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = Number((req.user as any).id);
    const chat = await db.transaction(async (tx: any) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(92147, ${userId})`);
      const existing = await tx.execute(sql`SELECT id, category, customer_name AS "customerName",
        site_url AS "siteUrl", created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"
        FROM buy_for_you_requests
        WHERE user_id=${userId} AND completed_at IS NULL
        ORDER BY updated_at DESC LIMIT 1`);
      const current = (existing as any).rows[0];
      if (current) return current;
      const created = await tx.execute(sql`INSERT INTO buy_for_you_requests
        (user_id, category, customer_name, email, phone, address, site_url)
        SELECT id, 'food', COALESCE(NULLIF(username, ''), 'Customer'), '', '', '', ''
        FROM users WHERE id=${userId}
        RETURNING id, category, customer_name AS "customerName", site_url AS "siteUrl",
          created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"`);
      return (created as any).rows[0] ?? null;
    });
    if (!chat) return res.status(404).json({ message: "Could not start an Eats chat." });
    res.json(chat);
  });
  app.post("/api/buy-for-you", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const { category } = req.body ?? {};
    const customerName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
    const address = typeof req.body?.address === "string" ? req.body.address.trim() : "";
    const siteUrl = typeof req.body?.siteUrl === "string" ? req.body.siteUrl.trim() : "";
    let validSiteUrl = false;
    try {
      const parsedSiteUrl = new URL(siteUrl);
      validSiteUrl = ["http:", "https:"].includes(parsedSiteUrl.protocol);
    } catch {}
    if (!["food", "weed", "facebook"].includes(category) || !customerName || customerName.length > 100 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
      phone.length < 7 || phone.length > 40 || address.length < 5 || address.length > 500 ||
      !validSiteUrl || siteUrl.length > 2048) {
      return res.status(400).json({ message: "Enter a valid category, name, email, phone number, address, and HTTP(S) site URL." });
    }
    const result = await db.execute(sql`INSERT INTO buy_for_you_requests
      (user_id, category, customer_name, email, phone, address, site_url)
      VALUES (${(req.user as any).id}, ${category}, ${customerName}, ${email}, ${phone}, ${address}, ${siteUrl})
      RETURNING id, category, customer_name AS "customerName", email, phone, address, site_url AS "siteUrl", created_at AS "createdAt"`);
    res.status(201).json((result as any).rows[0]);
  });
  app.get("/api/buy-for-you/:id/messages", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const requestId = Number(req.params.id);
    const owned = await db.execute(sql`SELECT id FROM buy_for_you_requests
      WHERE id=${requestId} AND user_id=${(req.user as any).id}`);
    if (!(owned as any).rows.length) return res.status(404).json({ message: "Request not found." });
    const messages = await db.execute(sql`SELECT id, sender_role AS "senderRole", message, created_at AS "createdAt"
      FROM buy_for_you_messages WHERE request_id=${requestId} ORDER BY created_at ASC`);
    res.json((messages as any).rows);
  });
  app.post("/api/buy-for-you/:id/messages", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const requestId = Number(req.params.id);
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 2000) return res.status(400).json({ message: "Message must be 1–2,000 characters." });
    const owned = await db.execute(sql`SELECT id FROM buy_for_you_requests
      WHERE id=${requestId} AND user_id=${(req.user as any).id}`);
    if (!(owned as any).rows.length) return res.status(404).json({ message: "Request not found." });
    const created = await db.execute(sql`INSERT INTO buy_for_you_messages (request_id, sender_role, message)
      VALUES (${requestId}, 'user', ${message}) RETURNING id`);
    await db.execute(sql`UPDATE buy_for_you_requests SET updated_at=NOW() WHERE id=${requestId}`);
    res.status(201).json((created as any).rows[0]);
  });
  app.get("/api/admin/eats", requireAdmin, async (_req, res) => {
    const result = await db.execute(sql`SELECT r.id, r.user_id AS "userId", r.category,
      r.customer_name AS "customerName", r.email, r.phone, r.address, r.site_url AS "siteUrl", r.created_at AS "createdAt",
      r.updated_at AS "updatedAt", r.completed_at AS "completedAt", r.charged_amount AS "chargedAmount",
      u.username, u.balance
      FROM buy_for_you_requests r JOIN users u ON u.id=r.user_id ORDER BY r.updated_at DESC`);
    res.json((result as any).rows);
  });
  app.post("/api/admin/eats/:id/complete", requireAdmin, async (req, res) => {
    const requestId = Number(req.params.id);
    const amountCents = Number(req.body?.amountCents);
    if (!Number.isSafeInteger(requestId) || requestId < 1 ||
      !Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 100000000) {
      return res.status(400).json({ message: "Enter a valid charge amount between $0.01 and $1,000,000.00." });
    }
    const result = await db.transaction(async (tx: any) => {
      const requestResult = await tx.execute(sql`SELECT id, user_id, completed_at
        FROM buy_for_you_requests WHERE id=${requestId} FOR UPDATE`);
      const request = (requestResult as any).rows[0];
      if (!request) return { error: "not_found" as const };
      if (request.completed_at) return { error: "already_completed" as const };

      const [debitedUser] = await tx.update(users)
        .set({ balance: sql`${users.balance} - ${amountCents}` })
        .where(and(eq(users.id, Number(request.user_id)), sql`${users.balance} >= ${amountCents}`))
        .returning({ balance: users.balance });
      if (!debitedUser) return { error: "insufficient_balance" as const };

      const completedResult = await tx.execute(sql`UPDATE buy_for_you_requests
        SET completed_at=NOW(), charged_amount=${amountCents}, updated_at=NOW()
        WHERE id=${requestId}
        RETURNING id, completed_at AS "completedAt", charged_amount AS "chargedAmount"`);
      const completed = (completedResult as any).rows[0];
      if (!completed) throw new Error("Eats completion could not be recorded; rolling back balance deduction.");
      await tx.insert(transactions).values({
        userId: Number(request.user_id),
        amount: -amountCents,
        type: "purchase",
        description: `Eats request #${requestId} completed`,
        paymentMethod: "Account balance",
      });
      return { completed, balance: debitedUser.balance };
    });
    if ("error" in result) {
      if (result.error === "not_found") return res.status(404).json({ message: "Eats request not found." });
      if (result.error === "already_completed") return res.status(409).json({ message: "This request has already been completed and charged." });
      return res.status(400).json({ message: "The customer does not have enough balance for this charge." });
    }
    res.json(result);
  });
  app.get("/api/admin/eats/:id/messages", requireAdmin, async (req, res) => {
    const requestId = Number(req.params.id);
    const found = await db.execute(sql`SELECT id FROM buy_for_you_requests WHERE id=${requestId}`);
    if (!(found as any).rows.length) return res.status(404).json({ message: "Request not found." });
    const messages = await db.execute(sql`SELECT id, sender_role AS "senderRole", message, created_at AS "createdAt"
      FROM buy_for_you_messages WHERE request_id=${requestId} ORDER BY created_at ASC`);
    res.json((messages as any).rows);
  });
  app.post("/api/admin/eats/:id/messages", requireAdmin, async (req, res) => {
    const requestId = Number(req.params.id);
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 2000) return res.status(400).json({ message: "Message must be 1–2,000 characters." });
    const found = await db.execute(sql`SELECT id FROM buy_for_you_requests WHERE id=${requestId}`);
    if (!(found as any).rows.length) return res.status(404).json({ message: "Request not found." });
    const created = await db.execute(sql`INSERT INTO buy_for_you_messages (request_id, sender_role, message)
      VALUES (${requestId}, 'admin', ${message}) RETURNING id`);
    await db.execute(sql`UPDATE buy_for_you_requests SET updated_at=NOW() WHERE id=${requestId}`);
    res.status(201).json((created as any).rows[0]);
  });
  app.get("/api/reviews", async (_req, res) => {
    const result = await db.execute(sql`SELECT r.id, r.title, r.seller_name AS "sellerName", r.item_type AS "itemType",
      r.content, r.image_id AS "imageId", r.created_at AS "createdAt", u.username
      FROM product_reviews r JOIN users u ON u.id = r.user_id
      WHERE r.status = 'approved' ORDER BY r.created_at DESC LIMIT 100`);
    res.json((result as any).rows);
  });
  app.get("/api/reviews/eligible", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const result = await db.execute(sql`SELECT oi.id AS "orderItemId", oi.item_type AS "itemType",
      COALESCE(p.name, cb.name, a.bank_name, CASE WHEN oi.item_type='card' THEN 'Card' ELSE 'Purchased item' END) AS title,
      COALESCE(cb.seller_name, seller.username, 'AnonymousRoad.cc') AS "sellerName",
      EXISTS(SELECT 1 FROM product_reviews r WHERE r.order_item_id=oi.id) AS "hasReview"
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      LEFT JOIN stock_items si ON si.id=oi.stock_item_id
      LEFT JOIN variants v ON v.id=oi.variant_id LEFT JOIN products p ON p.id=v.product_id
      LEFT JOIN cards c ON c.id=oi.card_id LEFT JOIN card_bases cb ON cb.id=c.base_id
      LEFT JOIN achs a ON a.id=oi.ach_id OR (oi.ach_id IS NULL AND oi.item_type='ach' AND a.full_item=o.delivery_content)
      LEFT JOIN users seller ON seller.id=COALESCE(si.seller_id, cb.owner_id, cb.created_by_id, a.seller_id)
      WHERE o.user_id=${(req.user as any).id} AND o.status IN ('fulfilled','delivering')
        AND oi.item_type IN ('card','ach','product') ORDER BY o.created_at DESC`);
    res.json((result as any).rows);
  });
  app.post("/api/reviews/upload", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const validated = validateImageUpload(req.body?.data);
    if (!validated) return res.status(400).json({ message: "Upload a PNG, JPEG, or WebP image smaller than 4 MB." });
    const image = await storage.uploadImage(`review-${randomBytes(12).toString("hex")}.${validated.extension}`, validated.mimeType, validated.data);
    res.status(201).json({ imageId: image.id, url: `/api/images/${image.id}` });
  });
  app.post("/api/reviews", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const orderItemId = Number(req.body?.orderItemId);
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const imageId = Number(req.body?.imageId);
    if (!Number.isInteger(orderItemId) || content.length < 1 || content.length > 2000 || !Number.isInteger(imageId)) {
      return res.status(400).json({ message: "Choose a purchase, add a photo, and write up to 2,000 characters." });
    }
    const eligible = await db.execute(sql`SELECT oi.id, oi.item_type, o.user_id, o.status,
      COALESCE(p.name, cb.name, a.bank_name, 'Card') AS title,
      COALESCE(cb.seller_name, seller.username, 'AnonymousRoad.cc') AS seller_name
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      LEFT JOIN stock_items si ON si.id=oi.stock_item_id
      LEFT JOIN variants v ON v.id=oi.variant_id LEFT JOIN products p ON p.id=v.product_id
      LEFT JOIN cards c ON c.id=oi.card_id LEFT JOIN card_bases cb ON cb.id=c.base_id
      LEFT JOIN achs a ON a.id=oi.ach_id OR (oi.ach_id IS NULL AND oi.item_type='ach' AND a.full_item=o.delivery_content)
      LEFT JOIN users seller ON seller.id=COALESCE(si.seller_id, cb.owner_id, cb.created_by_id, a.seller_id)
      WHERE oi.id=${orderItemId} AND o.user_id=${userId} AND o.status IN ('fulfilled','delivering')
        AND oi.item_type IN ('card','ach','product')`);
    const item = (eligible as any).rows[0];
    if (!item) return res.status(403).json({ message: "Reviews can only be submitted for your completed card, log, or bank purchases." });
    const image = await storage.getImage(imageId);
    if (!image) return res.status(400).json({ message: "Review photo not found." });
    try {
      const created = await db.execute(sql`INSERT INTO product_reviews
        (user_id, order_item_id, title, seller_name, item_type, content, image_id)
        VALUES (${userId}, ${orderItemId}, ${item.title}, ${item.seller_name}, ${item.item_type}, ${content}, ${imageId})
        RETURNING id, status`);
      res.status(201).json((created as any).rows[0]);
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ message: "You already reviewed this purchase." });
      throw error;
    }
  });
  app.get("/api/admin/reviews", requireAdmin, async (_req, res) => {
    const result = await db.execute(sql`SELECT r.*, u.username FROM product_reviews r
      JOIN users u ON u.id=r.user_id ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END, r.created_at DESC`);
    res.json((result as any).rows);
  });
  app.patch("/api/admin/reviews/:id", requireAdmin, async (req, res) => {
    const status = req.body?.status;
    if (status !== "approved" && status !== "denied") return res.status(400).json({ message: "Choose approve or deny." });
    const reviewId = Number(req.params.id);
    if (!Number.isSafeInteger(reviewId) || reviewId < 1) return res.status(400).json({ message: "Invalid review." });
    const result = await db.transaction(async (tx: any) => {
      const locked = await tx.execute(sql`SELECT id, user_id, status, credit_awarded_at AS "creditAwardedAt"
        FROM product_reviews WHERE id=${reviewId} FOR UPDATE`);
      const review = (locked as any).rows[0];
      if (!review) return { error: "not_found" as const };

      const awardCredit = status === "approved" && review.status !== "approved" && !review.creditAwardedAt;
      if (awardCredit) {
        await tx.execute(sql`UPDATE users SET balance=balance + 50 WHERE id=${Number(review.user_id)}`);
        await tx.insert(transactions).values({
          userId: Number(review.user_id),
          amount: 50,
          type: "review_reward",
          description: `Approved review #${reviewId} reward`,
        });
      }
      const updated = await tx.execute(sql`UPDATE product_reviews
        SET status=${status}, reviewed_at=NOW(),
            credit_awarded_at=CASE WHEN ${awardCredit} THEN NOW() ELSE credit_awarded_at END
        WHERE id=${reviewId}
        RETURNING id, status, credit_awarded_at AS "creditAwardedAt"`);
      return { review: (updated as any).rows[0], creditAwarded: awardCredit };
    });
    if ("error" in result) return res.status(404).json({ message: "Review not found." });
    res.json({ ...result.review, creditAwarded: result.creditAwarded, creditAmount: result.creditAwarded ? 50 : 0 });
  });

  // Keep the admin rate limit, but let each endpoint apply its own access rule.
  // Some worker dashboard endpoints intentionally live under /api/admin for
  // backwards compatibility and use isAdminOrWorker instead.
  app.use("/api/admin", adminLimiter);

  // Public announcements
  app.get("/api/announcements", async (req, res) => {
    const all = await storage.getAnnouncements();
    const bannerColor = await storage.getSetting("announcement_banner_color", "#5a0000");
    res.json(all.map((announcement) => ({ ...announcement, bannerColor })));
  });

  // Products
  app.get(api.products.list.path, async (req, res) => {
    const products = await storage.getProducts();
    res.json(products);
  });

  // Top selling products in the past hour
  app.get("/api/products/top-selling", async (req, res) => {
    try {
      const queryTop = async (windowMs: number | null) => {
        const base = db
          .select({
            productId: variants.productId,
            salesCount: sql<number>`cast(sum(${orderItems.quantity}) as int)`,
          })
          .from(orderItems)
          .innerJoin(orders, eq(orderItems.orderId, orders.id))
          .innerJoin(variants, eq(orderItems.variantId, variants.id));

        const q = windowMs
          ? base.where(and(
              sql`${orders.createdAt} >= ${new Date(Date.now() - windowMs)}`,
              sql`${orders.status} in ('fulfilled','delivering')`
            ))
          : base.where(sql`${orders.status} in ('fulfilled','delivering')`);

        return q.groupBy(variants.productId).orderBy(desc(sql`sum(${orderItems.quantity})`)).limit(2);
      };

      // Try 1h → 24h → all-time so top 2 are always shown
      let rows = await queryTop(60 * 60 * 1000);
      if (rows.length < 2) rows = await queryTop(24 * 60 * 60 * 1000);
      if (rows.length < 2) rows = await queryTop(null);
      if (rows.length === 0) return res.json([]);

      const allProducts = await storage.getProducts();
      const result = rows
        .map((r: any) => {
          const product = allProducts.find((p: any) => p.id === r.productId);
          if (!product) return null;
          return { ...product, salesCount: r.salesCount };
        })
        .filter(Boolean);

      res.json(result);
    } catch (err) {
      console.error("top-selling error:", err);
      res.json([]);
    }
  });

  app.get(api.products.get.path, async (req, res) => {
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid product ID" });
    const product = await storage.getProduct(id);
    if (!product) return res.status(404).json({ message: "Product not found" });
    res.json(product);
  });

  app.post(api.products.create.path, async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const description = typeof req.body?.description === "string" ? req.body.description.trim().slice(0, 5000) : "";
    const safeImage = sanitizeImageOrLinkUrl(req.body?.image ?? "", true);
    if (!name || name.length > 200 || safeImage === null) {
      return res.status(400).json({ message: "Provide a valid product name and safe image URL." });
    }
    const product = await storage.createProduct({
      name,
      description,
      image: safeImage,
      active: typeof req.body?.active === "boolean" ? req.body.active : true,
      pinned: typeof req.body?.pinned === "boolean" ? req.body.pinned : false,
    });
    res.status(201).json(product);
  });

  // Variants
  app.post(api.variants.create.path, async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const productId = parsePositiveId(req.body?.productId);
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const price = Number(req.body?.price);
    const comparePriceRaw = req.body?.comparePrice;
    const comparePrice = comparePriceRaw == null || comparePriceRaw === "" ? null : Number(comparePriceRaw);
    const minQuantity = req.body?.minQuantity === undefined ? 1 : Number(req.body.minQuantity);
    if (!productId || !name || name.length > 200 || !Number.isSafeInteger(price) || price < 0 || price > 100_000_000 || !Number.isSafeInteger(minQuantity) || minQuantity < 1 || minQuantity > 1000) {
      return res.status(400).json({ message: "Invalid variant fields." });
    }
    if (comparePrice !== null && (!Number.isSafeInteger(comparePrice) || comparePrice < 0 || comparePrice > 100_000_000)) {
      return res.status(400).json({ message: "Invalid compare price." });
    }
    const variant = await storage.createVariant({ productId, name, price, comparePrice, minQuantity });
    res.status(201).json(variant);
  });

  // Stock
  app.post(api.stock.add.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const variantId = parsePositiveId(req.body?.variantId);
    const rawContent = typeof req.body?.rawContent === "string" ? req.body.rawContent : "";
    if (!variantId || !rawContent.trim() || rawContent.length > 2_000_000) {
      return res.status(400).json({ message: "Valid variantId and stock content required" });
    }
    const sellerId = req.body.sellerId ? parsePositiveId(req.body.sellerId) ?? undefined : undefined;
    const count = await storage.addStockItems(variantId, rawContent, sellerId);
    res.json({ addedCount: count.added });
  });

  // Orders
  app.post(api.orders.create.path, checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const userId = (req.user as any).id;
      const { items, cardIds, discountCodeId, sellerId } = req.body;
      const productItems = (items || []).filter((i: any) => !i.cardId && i.variantId > 0)
        .map((i: any) => ({ ...i, sellerId: sellerId || i.sellerId || undefined }));
      const cardIdList: number[] = cardIds || [];

      await ensureUserGameTokensInitialized(Number(userId));
      const order = await storage.createOrder(userId, productItems, cardIdList, discountCodeId ?? null);
      const totalUnits =
        productItems.reduce((sum: number, i: any) => sum + Math.max(1, Number(i.quantity) || 1), 0) +
        cardIdList.length;
      const earnedTokens = calculateShopRewardPoints(totalUnits, order.total);
      const totalTokens = await awardGameTokens(Number(userId), earnedTokens);
      res.status(201).json({ ...order, earnedTokens, tokens: totalTokens });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.get(api.orders.list.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const orders = await storage.getOrders((req.user as any).id);
    const statuses = await getVouchStatusesForOrders((req.user as any).id);
    const latestByOrder = new Map<number, typeof statuses[number]>();
    for (const status of statuses) {
      if (!latestByOrder.has(status.orderId)) latestByOrder.set(status.orderId, status);
    }
    res.json(orders.map((order: any) => ({
      ...order,
      vouchStatus: latestByOrder.get(order.id)?.status ?? null,
      vouchRewardAmount: latestByOrder.get(order.id)?.rewardAmount ?? null,
      vouchReviewedAt: latestByOrder.get(order.id)?.reviewedAt ?? null,
    })));
  });

  app.get("/api/orders/export", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const orders = await storage.getOrders((req.user as any).id);
      const date = new Date().toISOString().slice(0, 10);
      const format = String(req.query.format ?? "txt").toLowerCase();

      if (format === "csv") {
        res
          .status(200)
          .set({
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="order-history-${date}.csv"`,
            "Cache-Control": "no-store",
          })
          .send(formatOrdersAsCsv(orders));
        return;
      }

      res
        .status(200)
        .set({
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="orders-${date}.txt"`,
          "Cache-Control": "no-store",
        })
        .send(formatOrdersAsText(orders));
    } catch (error) {
      console.error("[orders] export failed:", error);
      res.status(500).json({ message: "Unable to export orders right now." });
    }
  });

  app.get(api.orders.get.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid order ID" });
    const order = await storage.getOrder(id);
    if (!order || order.userId !== (req.user as any).id) {
      return res.status(404).json({ message: "Order not found" });
    }
    res.json(order);
  });

  // Telegram image vouches. Eligibility and reward values are always decided here.
  app.post("/api/vouches/create-token", vouchLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const orderId = Number(req.body?.orderId);
      if (!Number.isInteger(orderId) || orderId <= 0) return res.status(400).json({ message: "Invalid order." });
      const created = await createVouchToken((req.user as any).id, orderId);
      const botUrl = await getTelegramBotUrl();
      res.json({
        telegramUrl: `${botUrl}?start=${encodeURIComponent(created.token)}`,
        expiresAt: created.expiresAt,
        rewardAmount: 50,
      });
    } catch (error) {
      return vouchErrorResponse(error, res);
    }
  });

  app.get("/api/vouches/status", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const statuses = await getVouchStatusesForOrders((req.user as any).id);
    res.json(statuses);
  });

  // These endpoints are for a separately hosted bot or operational tooling.
  // The in-process bot uses the same service functions directly.
  app.post("/api/internal/vouches/validate-token", requireInternalApi, async (req, res) => {
    try {
      const result = await bindVouchToken(
        String(req.body?.token ?? ""),
        String(req.body?.telegramChatId ?? ""),
        String(req.body?.telegramUserId ?? ""),
        req.body?.telegramUsername ? String(req.body.telegramUsername) : null,
      );
      res.json({ valid: true, orderNumber: result.orderNumber, rewardAmount: result.rewardAmount, expiresAt: result.expiresAt });
    } catch (error) {
      return vouchErrorResponse(error, res);
    }
  });

  app.post("/api/internal/vouches/submit", requireInternalApi, async (req, res) => {
    try {
      const imageHash = String(req.body?.imageHash ?? "");
      if (!/^[a-f0-9]{64}$/.test(imageHash)) return res.status(400).json({ message: "Invalid image hash." });
      const vouch = await submitTelegramVouch({
        telegramChatId: String(req.body?.telegramChatId ?? ""),
        telegramUserId: String(req.body?.telegramUserId ?? ""),
        telegramUsername: req.body?.telegramUsername ? String(req.body.telegramUsername) : null,
        telegramFileId: String(req.body?.telegramFileId ?? ""),
        imageHash,
      });
      res.status(201).json({ id: vouch.id, status: vouch.status, orderId: vouch.order_id, rewardAmount: vouch.reward_amount });
    } catch (error) {
      return vouchErrorResponse(error, res);
    }
  });

  app.post("/api/internal/vouches/:id/approve", requireInternalApi, async (req, res) => {
    try {
      const adminId = String(req.body?.adminId ?? "");
      if (!adminId) return res.status(403).json({ message: "Admin identity is required." });
      const result = await approveVouch(Number(req.params.id), adminId);
      res.json({ id: result.vouch.id, status: result.vouch.status, rewardAmount: result.rewardAmount });
    } catch (error) {
      return vouchErrorResponse(error, res);
    }
  });

  app.post("/api/internal/vouches/:id/reject", requireInternalApi, async (req, res) => {
    try {
      const adminId = String(req.body?.adminId ?? "");
      if (!adminId) return res.status(403).json({ message: "Admin identity is required." });
      const result = await rejectVouch(Number(req.params.id), adminId, req.body?.reason);
      res.json({ id: result.vouch.id, status: result.vouch.status });
    } catch (error) {
      return vouchErrorResponse(error, res);
    }
  });

  app.get("/api/internal/vouches/stats", requireInternalApi, async (_req, res) => {
    res.json(await getVouchStats());
  });

  app.get("/api/internal/vouches/recent", requireInternalApi, async (req, res) => {
    res.json(await getRecentVouches(Number(req.query.limit) || 10));
  });

  // Wallet & Redeem
  app.post(api.wallet.redeem.path, walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const codeValue = String(req.body?.code ?? "").trim().toUpperCase();
    const code = await storage.getRedeemCode(codeValue);
    
    if (!code || code.isUsed) {
      return res.status(400).json({ message: "Invalid or used code" });
    }

    const userId = (req.user as any).id;
    if (code.code.startsWith("GIFT-")) {
      return res.status(400).json({ message: "Telegram store-credit rewards are no longer available" });
    }

    const claimed = await storage.markRedeemCodeUsed(code.id, userId);
    if (!claimed) {
      return res.status(400).json({ message: "Invalid or used code" });
    }
    const updatedUser = await storage.updateUserBalance(userId, code.amount);
    await storage.createTransaction(userId, code.amount, "deposit", `Redeemed code: ${code.code}`);

    res.json({ newBalance: updatedUser.balance, amountAdded: code.amount });
  });

  app.get(api.wallet.transactions.path, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const txs = await storage.getTransactions((req.user as any).id);
    res.json(txs);
  });

  // Combined deposits list (crypto + cashapp deposits) for topup history
  app.get("/api/deposits", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    try {
      // Crypto deposit payments
      const cryptoRows = await db
        .select()
        .from(cryptoPayments)
        .where(and(eq(cryptoPayments.userId, userId), eq(cryptoPayments.purpose, "deposit")))
        .orderBy(desc(cryptoPayments.createdAt))
        .limit(30);

       // Manual deposit orders (CashApp, Venmo, Chime, Zelle)
      const cashappRows = await db
        .select()
        .from(orders)
        .where(and(eq(orders.userId, userId), sql`${orders.paymentMethod} IN ('CashApp','Venmo','Chime','Zelle','Apple Pay')`))
        .orderBy(desc(orders.createdAt))
        .limit(30);

      // Filter cashapp orders that are deposit-only (no order items)
      const allOrderIds = cashappRows.map((o: any) => o.id);
      let depositOnlyCashapp = cashappRows;
      if (allOrderIds.length > 0) {
        const itemsInOrders = await db
          .select({ orderId: orderItems.orderId })
          .from(orderItems)
          .where(sql`${orderItems.orderId} = ANY(ARRAY[${sql.join(allOrderIds.map((id: any) => sql`${id}`), sql`, `)}]::int[])`);
        const orderIdsWithItems = new Set(itemsInOrders.map((i: any) => i.orderId));
        depositOnlyCashapp = cashappRows.filter((o: any) => !orderIdsWithItems.has(o.id));
      }

      const cryptoDeposits = cryptoRows.map((p: any) => ({
        id: `crypto_${p.id}`,
        orderId: null,
        type: "crypto" as const,
        amount: p.amount,
        status: p.status,
        paymentId: p.forebitPaymentId,
        checkoutUrl: p.checkoutUrl,
        createdAt: p.createdAt,
      }));

      const cashappDeposits = depositOnlyCashapp.map((o: any) => ({
        id: `cashapp_${o.id}`,
        orderId: o.orderId,
         type: (o.paymentMethod?.toLowerCase().replace(/\s+/g, "") ?? "cashapp") as "cashapp" | "venmo" | "chime" | "zelle" | "applepay",
        amount: o.total,
        status: o.status,
        paymentNote: o.paymentNote,
        createdAt: o.createdAt,
      }));

      const all = [...cryptoDeposits, ...cashappDeposits].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );

      res.json(all);
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  // Admin: all deposits from all users
  app.get("/api/admin/deposits", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const cryptoRows = await db
        .select({
          id: cryptoPayments.id, userId: cryptoPayments.userId, amount: cryptoPayments.amount,
          status: cryptoPayments.status, createdAt: cryptoPayments.createdAt,
          username: users.username,
        })
        .from(cryptoPayments)
        .leftJoin(users, eq(cryptoPayments.userId, users.id))
        .where(eq(cryptoPayments.purpose, "deposit"))
        .orderBy(desc(cryptoPayments.createdAt))
        .limit(200);

      const cashappRows = await db
        .select({
          id: orders.id, userId: orders.userId, total: orders.total,
          status: orders.status, paymentNote: orders.paymentNote, createdAt: orders.createdAt,
          paymentMethod: orders.paymentMethod, username: users.username,
        })
        .from(orders)
        .leftJoin(users, eq(orders.userId, users.id))
          .where(sql`${orders.paymentMethod} IN ('CashApp','Venmo','Chime','Zelle','Apple Pay')`)
        .orderBy(desc(orders.createdAt))
        .limit(200);

      const allOrderIds = cashappRows.map((o: any) => o.id);
      let depositOnlyCashapp = cashappRows;
      if (allOrderIds.length > 0) {
        const itemsInOrders = await db
          .select({ orderId: orderItems.orderId })
          .from(orderItems)
          .where(sql`${orderItems.orderId} = ANY(ARRAY[${sql.join(allOrderIds.map((id: any) => sql`${id}`), sql`, `)}]::int[])`);
        const orderIdsWithItems = new Set(itemsInOrders.map((i: any) => i.orderId));
        depositOnlyCashapp = cashappRows.filter((o: any) => !orderIdsWithItems.has(o.id));
      }

      const result = [
        ...cryptoRows.map((p: any) => ({
          id: `crypto_${p.id}`, type: "crypto", username: p.username ?? "?",
          amount: p.amount, status: p.status, createdAt: p.createdAt,
        })),
        ...depositOnlyCashapp.map((o: any) => ({
          id: `cashapp_${o.id}`, type: o.paymentMethod?.toLowerCase().replace(/\s+/g, "") ?? "cashapp", username: o.username ?? "?",
          amount: o.total, status: o.status, paymentNote: o.paymentNote, createdAt: o.createdAt,
        })),
      ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      res.json(result);
    } catch (e: any) {
      res.status(500).json({ message: e.message });
    }
  });

  // Games
  app.post(api.games.dice.path, gameLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    if (await storage.getSetting("feature_games", "true") === "false" || await storage.getSetting("feature_dice", "true") === "false") {
      return res.status(404).json({ message: "Dice is currently unavailable." });
    }
    const user = req.user as any;
    const bet = Number(req.body.betAmount);

    if (!Number.isSafeInteger(bet) || bet < 1) {
      return res.status(400).json({ message: "Invalid bet amount." });
    }
    if (bet > 100000) {
      return res.status(400).json({ message: "Bet amount exceeds maximum allowed." });
    }

    const debitedUser = await storage.debitUserBalanceIfSufficient(user.id, bet);
    if (!debitedUser) return res.status(400).json({ message: "Insufficient balance" });
    await storage.createTransaction(user.id, -bet, "loss", "Dice game bet");

    // Game Logic: Roll 2 dice (1-6). Higher total wins.
    const userRoll = [randomInt(1, 7), randomInt(1, 7)];
    const systemRoll = [randomInt(1, 7), randomInt(1, 7)];
    
    const userTotal = userRoll[0] + userRoll[1];
    const systemTotal = systemRoll[0] + systemRoll[1];
    
    const won = userTotal > systemTotal;
    let payout = 0;

    if (won) {
      payout = Math.round(bet * 1.58); // About 70% theoretical RTP for higher-of-two-2d6
      await storage.updateUserBalance(user.id, payout);
      await storage.createTransaction(user.id, payout, "win", "Dice game win");
    }

    const updatedUser = await storage.getUser(user.id);

    res.json({
      won,
      roll: userRoll,
      systemRoll: systemRoll,
      userTotal,
      systemTotal,
      payout,
      newBalance: updatedUser?.balance ?? debitedUser.balance,
    });
  });

  // Mines — one-shot minefield game. The selected cell is represented by the
  // server-side outcome; the full grid is returned for the result animation.
  app.post(api.games.mines.path, gameLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    if (await storage.getSetting("feature_games", "true") === "false" || await storage.getSetting("feature_mines", "true") === "false") {
      return res.status(404).json({ message: "Mines is currently unavailable." });
    }

    const bet = Number(req.body?.betAmount);
    const difficulty = req.body?.difficulty;
    const settings = {
      simple: { mineCount: 3, multiplier: 0.795455 },
      extreme: { mineCount: 7, multiplier: 0.972222 },
      impossible: { mineCount: 11, multiplier: 1.25 },
    } as const;

    if (!Number.isSafeInteger(bet) || bet < 1) {
      return res.status(400).json({ message: "Invalid bet amount." });
    }
    if (typeof difficulty !== "string" || !Object.hasOwn(settings, difficulty)) {
      return res.status(400).json({ message: "Invalid difficulty." });
    }
    if (bet > 100000) {
      return res.status(400).json({ message: "Bet amount exceeds maximum allowed." });
    }

    const userId = (req.user as any).id;
    const debitedUser = await storage.debitUserBalanceIfSufficient(userId, bet);
    if (!debitedUser) {
      return res.status(400).json({ message: "Insufficient balance" });
    }

    const { mineCount, multiplier } = settings[difficulty as keyof typeof settings];
    const minePositions = new Set<number>();
    while (minePositions.size < mineCount) {
      minePositions.add(randomInt(0, 25));
    }
    const grid = Array.from({ length: 25 }, (_, index) => minePositions.has(index) ? 1 : 0);
    const selectedCell = randomInt(0, 25);
    const won = grid[selectedCell] === 0;
    const payout = won ? Math.round(bet * multiplier) : 0;

    await storage.createTransaction(userId, -bet, "loss", `Mines game bet (${difficulty})`);
    if (won) {
      await storage.updateUserBalance(userId, payout);
      await storage.createTransaction(userId, payout, "win", `Mines game win (${difficulty})`);
    }

    const updatedUser = await storage.getUser(userId);
    res.json({
      gameId: randomBytes(16).toString("hex"),
      won,
      payout,
      newBalance: updatedUser?.balance ?? debitedUser.balance,
      grid,
    });
  });

  // Plinko — eight fair server-side left/right steps with a disclosed 70% RTP.
  app.post(api.games.plinko.path, gameLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    if (await storage.getSetting("feature_games", "true") === "false" || await storage.getSetting("feature_plinko", "true") === "false") {
      return res.status(404).json({ message: "Plinko is currently unavailable." });
    }

    const bet = Number(req.body?.betAmount);
    if (!Number.isFinite(bet) || !Number.isInteger(bet) || bet < 1) {
      return res.status(400).json({ message: "Invalid bet amount." });
    }
    if (bet > 100000) {
      return res.status(400).json({ message: "Bet amount exceeds maximum allowed." });
    }

    const userId = (req.user as any).id;
    const path = Array.from({ length: 8 }, () => randomInt(0, 2));
    const slot = path.reduce((position, step) => position + step, 0);
    const multipliers = [2.182704, 1.60065, 0.945838, 0.654811, 0.327406, 0.654811, 0.945838, 1.60065, 2.182704] as const;
    const multiplier = multipliers[slot];
    const payout = Math.round(bet * multiplier);

    const [debitedUser] = await db.update(users)
      .set({ balance: sql`${users.balance} - ${bet}` })
      .where(and(eq(users.id, userId), sql`${users.balance} >= ${bet}`))
      .returning({ balance: users.balance });
    if (!debitedUser) {
      return res.status(400).json({ message: "Insufficient balance" });
    }

    await storage.createTransaction(userId, -bet, "loss", "Plinko game bet");
    if (payout > 0) {
      await storage.updateUserBalance(userId, payout);
      await storage.createTransaction(userId, payout, "win", `Plinko payout (${multiplier}x)`);
    }

    const updatedUser = await storage.getUser(userId);
    res.json({
      path,
      slot,
      multiplier,
      payout,
      profit: payout - bet,
      newBalance: updatedUser?.balance ?? debitedUser.balance,
    });
  });

  // User - Update Email
  app.patch("/api/user/email", passwordChangeLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    try {
      const normalizedEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
      if (!normalizedEmail || normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ message: "Valid email required" });
      }
      if (!currentPassword) {
        return res.status(400).json({ message: "Current password is required to change your email" });
      }
      const userId = (req.user as any).id;
      const [currentUser] = await db.select().from(users).where(eq(users.id, userId));
      if (!currentUser) return res.status(404).json({ message: "User not found" });
      if (isConfiguredAdminEmail(normalizedEmail) && currentUser.role !== "admin") {
        return res.status(403).json({ message: "This email address is reserved." });
      }
      const isMatch = await comparePassword(currentPassword, currentUser.password);
      if (!isMatch) return res.status(400).json({ message: "Current password is incorrect" });

      const user = await storage.updateUser(userId, { email: normalizedEmail });
      res.json(toPublicUser(user as any));
    } catch (e: any) {
      if (e?.code === "23505") return res.status(409).json({ message: "That email is already in use" });
      res.status(400).json({ message: e.message });
    }
  });

  // User - Update Telegram username
  app.patch("/api/user/telegram", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    try {
      const rawTelegramUsername = req.body?.telegramUsername;
      if (typeof rawTelegramUsername !== "string") {
        return res.status(400).json({ message: "Telegram username must be text" });
      }

      const telegramUsername = rawTelegramUsername.trim().replace(/^@+/, "");
      if (telegramUsername.length > 64 || !/^[a-zA-Z0-9_]*$/.test(telegramUsername)) {
        return res.status(400).json({ message: "Invalid Telegram username" });
      }

      const user = await storage.updateUser((req.user as any).id, { telegramUsername });
      res.json(user);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.post("/api/telegram/daily-rewards/link-code", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    try {
      await ensureTelegramReferralSchema();
      const code = randomBytes(5).toString("hex").toUpperCase();
      const codeHash = createHash("sha256").update(code).digest("hex");
      const userId = Number((req.user as any).id);
      await pool.query(
        `DELETE FROM telegram_daily_reward_link_codes WHERE user_id = $1 AND consumed_at IS NULL`,
        [userId],
      );
      await pool.query(
        `INSERT INTO telegram_daily_reward_link_codes (code_hash, user_id, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '15 minutes')`,
        [codeHash, userId],
      );
      res.json({ code, expiresInMinutes: 15 });
    } catch (error) {
      console.error("Daily reward Telegram link code failed:", error);
      res.status(503).json({ message: "Daily rewards linking is temporarily unavailable." });
    }
  });


  const getFreeCardStatus = async (userId: number) => {
    const result = await pool.query(
      `SELECT
         COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND type IN ('deposit','manual_deposit')), 0)::int AS lifetime_deposits,
         COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND type IN ('deposit','manual_deposit') AND created_at >= date_trunc('month', timezone('UTC', now()))), 0)::int AS month_deposits,
         COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND type IN ('deposit','manual_deposit') AND created_at >= date_trunc('week', timezone('UTC', now()))), 0)::int AS week_deposits,
         COUNT(*) FILTER (WHERE type = 'free_card_claim' AND created_at >= date_trunc('day', timezone('UTC', now())))::int AS claimed_today
       FROM transactions WHERE user_id = $1`,
      [userId],
    );
    const inventory = await pool.query(`SELECT COUNT(*)::int AS available FROM cards WHERE is_sold = false`);
    const monthDeposits = Number(result.rows[0]?.month_deposits ?? 0);
    const totalDeposited = Number(result.rows[0]?.lifetime_deposits ?? 0);
    const claimedToday = Number(result.rows[0]?.claimed_today ?? 0);
    const isVip = monthDeposits >= 50000;
    const eligible = monthDeposits >= 10000;
    const dailyAllowance = isVip ? 2 : eligible ? 1 : 0;
    const rank = totalDeposited >= 100000 ? "nyc" : totalDeposited >= 50000 ? "vip" : totalDeposited >= 10000 ? "regular" : "newbie";
    const discountPct = rank === "nyc" ? 10 : rank === "vip" ? 5 : rank === "regular" ? 2 : 0;
    const nextRankAt = rank === "newbie" ? 10000 : rank === "regular" ? 50000 : rank === "vip" ? 100000 : null;
    return {
      totalDeposited,
      rank,
      discountPct,
      nextRankAt,
      paidDepositsMonth: monthDeposits,
      paidDepositsWeek: Number(result.rows[0]?.week_deposits ?? 0),
      isVip,
      eligible,
      dailyAllowance,
      claimedToday,
      remainingToday: Math.max(0, dailyAllowance - claimedToday),
      poolLeft: Number(inventory.rows[0]?.available ?? 0),
      poolResetAt: await pool.query(`SELECT (date_trunc('day', timezone('UTC', now())) + INTERVAL '1 day') AS reset_at`).then((value: any) => value.rows[0]?.reset_at),
    };
  };

  app.get("/api/user/rank", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      res.json(await getFreeCardStatus(Number((req.user as any).id)));
    } catch (error) {
      console.error("VIP status lookup failed:", error);
      res.status(503).json({ message: "VIP status is temporarily unavailable." });
    }
  });
  app.get("/api/leaderboard", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const currentUserId = Number((req.user as any).id);
      const result = await pool.query(
        `SELECT u.id,
                u.username,
                COALESCE(SUM(t.amount) FILTER (
                  WHERE t.amount > 0 AND t.type IN ('deposit','manual_deposit')
                  AND t.created_at >= date_trunc('month', timezone('UTC', now()))
                ), 0)::int AS month_deposits
         FROM users u
         JOIN transactions t ON t.user_id = u.id
         WHERE u.is_banned = false
         GROUP BY u.id, u.username
         HAVING COALESCE(SUM(t.amount) FILTER (
                  WHERE t.amount > 0 AND t.type IN ('deposit','manual_deposit')
                  AND t.created_at >= date_trunc('month', timezone('UTC', now()))
                ), 0) > 0
         ORDER BY month_deposits DESC, u.id ASC
         LIMIT 25`,
      );
      const entries = result.rows.map((row: any, index: number) => ({
        rank: index + 1,
        userId: row.id,
        username: row.username,
        monthDeposits: Number(row.month_deposits ?? 0),
        isVip: Number(row.month_deposits ?? 0) >= 50000,
        isCurrentUser: Number(row.id) === currentUserId,
      }));
      res.json({ entries });
    } catch (error) {
      console.error("Leaderboard lookup failed:", error);
      res.status(503).json({ message: "Leaderboard is temporarily unavailable." });
    }
  });

  app.get("/api/user/free-card/status", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      res.json(await getFreeCardStatus(Number((req.user as any).id)));
    } catch (error) {
      console.error("Free card status lookup failed:", error);
      res.status(503).json({ message: "Free CC status is temporarily unavailable." });
    }
  });
  app.get("/api/user/free-card/history", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const history = await pool.query(
      `SELECT t.id, t.description, t.created_at AS "createdAt", o.order_id AS "orderId"
       FROM transactions t LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = $1 AND t.type = 'free_card_claim'
       ORDER BY t.created_at DESC LIMIT 50`,
      [Number((req.user as any).id)],
    );
    res.json(history.rows);
  });

  app.post("/api/user/free-card/claim", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = Number((req.user as any).id);
    const quantity = Number(req.body?.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2) {
      return res.status(400).json({ message: "Choose a quantity from 1 to 2." });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
      const statusResult = await client.query(
        `SELECT
           COALESCE(SUM(amount) FILTER (WHERE amount > 0 AND type IN ('deposit','manual_deposit') AND created_at >= date_trunc('month', timezone('UTC', now()))), 0)::int AS month_deposits,
           COUNT(*) FILTER (WHERE type = 'free_card_claim' AND created_at >= date_trunc('day', timezone('UTC', now())))::int AS claimed_today
         FROM transactions WHERE user_id = $1`,
        [userId],
      );
      const monthDeposits = Number(statusResult.rows[0]?.month_deposits ?? 0);
      const allowance = monthDeposits >= 50000 ? 2 : monthDeposits >= 10000 ? 1 : 0;
      const remaining = Math.max(0, allowance - Number(statusResult.rows[0]?.claimed_today ?? 0));
      if (!allowance) {
        await client.query("ROLLBACK");
        return res.status(403).json({ message: "Deposit at least $100 this UTC month to unlock Free CC." });
      }
      if (quantity > remaining) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: `You can claim up to ${remaining} more Free CC today.` });
      }
      const cardResult = await client.query(
        `SELECT id, card_number, masked_card, expiry, cvv, country, extras
         FROM cards WHERE is_sold = false ORDER BY random() LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [quantity],
      );
      const cards = cardResult.rows;
      if (cards.length < quantity) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "The daily Free CC pool does not have enough cards remaining." });
      }

      const publicOrderId = `FREE-CC-${randomBytes(8).toString("hex").toUpperCase()}`;
      const deliveryContent = cards.map((card: any) => [card.card_number, card.expiry, card.cvv, card.country, card.extras].filter(Boolean).join("|")).join("\n");
      const orderResult = await client.query(
        `INSERT INTO orders (order_id, user_id, status, total, paid_amount, delivery_content, payment_method)
         VALUES ($1, $2, 'fulfilled', 0, 0, $3, 'free-card') RETURNING id`,
        [publicOrderId, userId, deliveryContent],
      );
      const orderDbId = orderResult.rows[0].id;
      const cardIds = cards.map((card: any) => Number(card.id));
      const updatedCards = await client.query(
        `UPDATE cards SET is_sold = true, user_id = $1 WHERE id = ANY($2::int[]) AND is_sold = false RETURNING id`,
        [userId, cardIds],
      );
      if (updatedCards.rowCount !== quantity) throw new Error("Some cards were claimed by another user.");
      for (const card of cards) {
        await client.query(
          `INSERT INTO order_items (order_id, variant_id, stock_item_id, card_id, item_type, price, quantity)
           VALUES ($1, NULL, NULL, $2, 'card', 0, 1)`,
          [orderDbId, card.id],
        );
        await client.query(
          `INSERT INTO transactions (user_id, amount, type, description, order_id, created_at)
           VALUES ($1, 0, 'free_card_claim', $2, $3, timezone('UTC', now()))`,
          [userId, `Free CC daily claim (${card.masked_card})`, orderDbId],
        );
      }
      await client.query("COMMIT");
      res.json({ orderId: publicOrderId, quantity });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Free card claim failed:", error);
      res.status(500).json({ message: "Could not claim a free card right now." });
    } finally {
      client.release();
    }
  });

  // User - Update Password
  app.patch("/api/user/password", passwordChangeLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Not authenticated" });
    try {
      const { currentPassword, newPassword } = req.body;
      if (!currentPassword || !newPassword) return res.status(400).json({ message: "Both passwords required" });
      if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > 512) {
        return res.status(400).json({ message: `Password must be between ${MIN_PASSWORD_LENGTH} and 512 characters` });
      }
      const userId = (req.user as any).id;
      const [currentUser] = await db.select().from(users).where(eq(users.id, userId));
      if (!currentUser) return res.status(404).json({ message: "User not found" });
      const isMatch = await comparePassword(currentPassword, currentUser.password);
      if (!isMatch) return res.status(400).json({ message: "Current password is incorrect" });
      const hashed = await hashPassword(newPassword);
      await storage.updateUser(userId, { password: hashed });
      await revokeUserSessions(userId, (req as any).sessionID);
      console.info(`[security] password changed for user ${userId}`);
      res.json({ success: true });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin - Deliver Order
  app.post(api.admin.deliverOrder.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const orderId = parsePositiveId(req.params.id);
      if (!orderId) return res.status(400).json({ message: "Invalid order ID" });
      // Accept either deliveryContents (per-product map) or legacy deliveryContent (string)
      let content: string;
      if (req.body.deliveryContents && typeof req.body.deliveryContents === "object") {
        content = JSON.stringify(req.body.deliveryContents);
      } else {
        content = typeof req.body.deliveryContent === "string" ? req.body.deliveryContent : "";
      }
      const order = await storage.updateOrderDelivery(orderId, content);
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin - Ban User
  app.post(api.admin.banUser.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const targetId = parsePositiveId(req.params.id);
      if (!targetId) return res.status(400).json({ message: "Invalid user ID" });
      if (targetId === (req.user as any).id) return res.status(403).json({ message: "Cannot ban your own account" });
      const target = await storage.getUser(targetId);
      if (!target) return res.status(404).json({ message: "User not found" });
      if (isConfiguredAdminEmail(target.email)) return res.status(403).json({ message: "Protected admin account cannot be banned" });
      const user = await storage.banUser(targetId);
      await revokeUserSessions(targetId);
      res.json(toPublicUser(user as any));
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin - Unban User
  app.post(api.admin.unbanUser.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const targetId = parsePositiveId(req.params.id);
      if (!targetId) return res.status(400).json({ message: "Invalid user ID" });
      const user = await storage.unbanUser(targetId);
      if (!user) return res.status(404).json({ message: "User not found" });
      res.json(toPublicUser(user as any));
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Verification - Submit
  app.post("/api/verification/submit", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const userId = (req.user as any).id;
      const rawUsername = typeof req.body?.telegramUsername === "string" ? req.body.telegramUsername.trim().replace(/^@+/, "") : "";
      const channelName = typeof req.body?.channelName === "string" ? req.body.channelName.trim() : "";
      const channelLink = typeof req.body?.channelLink === "string" ? req.body.channelLink.trim() : "";
      const agreedToTerms = req.body?.agreedToTerms === true;
      if (!agreedToTerms) return res.status(400).json({ message: "Must agree to terms" });
      if (!/^[a-zA-Z0-9_]{2,64}$/.test(rawUsername)) {
        return res.status(400).json({ message: "Enter a valid Telegram username" });
      }
      if (!channelName || channelName.length > 100) {
        return res.status(400).json({ message: "Channel name must be 1–100 characters" });
      }
      const safeChannelLink = sanitizeImageOrLinkUrl(channelLink, false);
      if (!safeChannelLink || safeChannelLink.length > 300) {
        return res.status(400).json({ message: "Channel link must be a valid HTTP or HTTPS URL" });
      }
      const existing = await db.select().from(verifications).where(eq(verifications.userId, userId));
      if (existing.length > 0) {
        const existingStatus = existing[0].status;
        if (existingStatus === "approved") {
          return res.status(400).json({ message: "Already verified" });
        }
        const [updated] = await db.update(verifications).set({
          telegramUsername: rawUsername,
          channelLink: safeChannelLink,
          channelName,
          agreedToTerms: true,
          status: "pending" as any,
          adminNote: "",
          termMessage: "",
        }).where(eq(verifications.userId, userId)).returning();
        return res.json(updated);
      }
      const [verif] = await db.insert(verifications).values({
        userId,
        telegramUsername: rawUsername,
        channelLink: safeChannelLink,
        channelName,
        agreedToTerms: true,
      }).returning();
      res.status(201).json(verif);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Verification - Get Mine
  app.get("/api/verification/me", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const [verif] = await db.select().from(verifications).where(eq(verifications.userId, (req.user as any).id));
    res.json(verif || null);
  });

  // Admin - List Verifications
  app.get("/api/admin/verifications", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const all = await db.select().from(verifications).orderBy(verifications.createdAt);
    res.json(all);
  });

  // Admin - Approve Verification
  app.post("/api/admin/verifications/:id/approve", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const [verif] = await db.update(verifications).set({ status: "approved" as any, adminNote: req.body.note || "" }).where(eq(verifications.id, Number(req.params.id))).returning();
    res.json(verif);
  });

  // Admin - Deny Verification
  app.post("/api/admin/verifications/:id/deny", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const [verif] = await db.update(verifications).set({ status: "denied" as any, adminNote: req.body.note || "" }).where(eq(verifications.id, Number(req.params.id))).returning();
    res.json(verif);
  });

  // Admin - Term a seller (ban with message)
  app.post("/api/admin/verifications/:id/term", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const [verif] = await db.update(verifications).set({ status: "termed" as any, termMessage: req.body.message || "" }).where(eq(verifications.id, Number(req.params.id))).returning();
    res.json(verif);
  });

  // Admin - Unverify a seller (revoke, must reapply)
  app.post("/api/admin/verifications/:id/unverify", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const [verif] = await db.update(verifications).set({ status: "denied" as any, adminNote: "Verification revoked by admin" }).where(eq(verifications.id, Number(req.params.id))).returning();
    res.json(verif);
  });

  // Admin - Sellers list (all submitted verifications for management)
  app.get("/api/admin/sellers", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    try {
      const { rows } = await db.execute(sql`
        SELECT v.id, v.user_id, v.telegram_username, v.channel_link, v.channel_name,
               v.agreed_to_terms, v.status, v.admin_note, v.term_message, v.created_at,
               u.id as u_id, u.username as u_username, u.email as u_email
        FROM verifications v
        LEFT JOIN users u ON u.id = v.user_id
        ORDER BY v.created_at DESC
      `) as any;
      const result = [];
      for (const row of rows) {
        if (!row.u_id) continue;
        const { rows: ipRows } = await db.execute(sql`SELECT ip FROM user_ips WHERE user_id = ${row.user_id} ORDER BY logged_at DESC`) as any;
        const uniqueIps = Array.from(new Set(ipRows.map((i: any) => i.ip)));
        result.push({
          id: row.id, userId: row.user_id, telegramUsername: row.telegram_username,
          channelLink: row.channel_link, channelName: row.channel_name,
          agreedToTerms: row.agreed_to_terms, status: row.status,
          adminNote: row.admin_note, termMessage: row.term_message, createdAt: row.created_at,
          user: { id: row.u_id, username: row.u_username, email: row.u_email },
          ips: uniqueIps, totalLogins: ipRows.length,
        });
      }
      res.json(result);
    } catch (e: any) {
      console.error("sellers route error:", e);
      res.status(500).json({ message: e.message });
    }
  });

  // Admin - Approved sellers only (for mail recipient dropdown)
  app.get("/api/admin/sellers/approved", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    try {
      const { rows } = await db.execute(sql`
        SELECT v.id, v.user_id, v.telegram_username, v.channel_link, v.channel_name,
               v.agreed_to_terms, v.status, v.admin_note, v.term_message, v.created_at,
               u.id as u_id, u.username as u_username, u.email as u_email
        FROM verifications v
        LEFT JOIN users u ON u.id = v.user_id
        WHERE v.status = 'approved'
        ORDER BY v.created_at DESC
      `) as any;
      const result = rows.filter((r: any) => r.u_id).map((row: any) => ({
        id: row.id, userId: row.user_id, telegramUsername: row.telegram_username,
        channelLink: row.channel_link, channelName: row.channel_name,
        agreedToTerms: row.agreed_to_terms, status: row.status,
        adminNote: row.admin_note, termMessage: row.term_message, createdAt: row.created_at,
        user: { id: row.u_id, username: row.u_username, email: row.u_email },
      }));
      res.json(result);
    } catch (e: any) {
      console.error("sellers/approved route error:", e);
      res.status(500).json({ message: e.message });
    }
  });

  // === MAIL ROUTES ===

  // Admin: send mail to one seller or all sellers
  app.post("/api/admin/mails/send", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const { title, body, recipientId } = req.body;
    if (!title?.trim() || !body?.trim()) return res.status(400).json({ message: "Title and body required" });
    const [mail] = await db.insert(mails).values({
      title: title.trim(),
      body: body.trim(),
      senderId: (req.user as any).id,
      recipientId: recipientId ? Number(recipientId) : null,
    }).returning();
    res.json(mail);
  });

  // User: get own mails (all-sellers broadcasts + personal)
  app.get("/api/mails", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const allMails = await db.select().from(mails).orderBy(desc(mails.createdAt));
    const myMails = allMails.filter((m: any) => m.recipientId === null || m.recipientId === userId);
    const reads = await db.select().from(mailReads).where(eq(mailReads.userId, userId));
    const readIds = new Set(reads.map((r: any) => r.mailId));
    res.json(myMails.map((m: any) => ({ ...m, isRead: readIds.has(m.id) })));
  });

  // User: mark mail as read
  app.post("/api/mails/:id/read", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const mailId = Number(req.params.id);
    const existing = await db.select().from(mailReads).where(and(eq(mailReads.mailId, mailId), eq(mailReads.userId, userId)));
    if (existing.length === 0) {
      await db.insert(mailReads).values({ mailId, userId });
    }
    res.json({ ok: true });
  });

  // Admin - Update Order Status
  app.patch("/api/admin/orders/:id/status", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const { status } = req.body;
      const [order] = await db.update(orders).set({ status } as any).where(eq(orders.id, Number(req.params.id))).returning();
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin - Test Order (No Payment)
  app.post("/api/admin/test-order", async (req, res) => {
    if (process.env.NODE_ENV === "production") {
      return res.status(404).json({ message: "Not found" });
    }
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const { productId, variantId, quantity } = req.body;
      const [variant] = await db.select().from(variants).where(eq(variants.id, variantId));
      if (!variant) throw new Error("Variant not found");
      
      const total = variant.price * quantity;
      const orderId = `TEST-${Date.now()}`;
      
      const [order] = await db.insert(orders).values({
        orderId,
        userId: (req.user as any).id,
        status: "delivering" as any,
        total
      }).returning();

      await db.insert(orderItems).values({
        orderId: order.id,
        variantId: variant.id,
        stockItemId: null,
        cardId: null,
        itemType: "product",
        price: variant.price,
        quantity,
      });
      
      res.status(201).json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin
  app.get(api.admin.dashboard.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const stats = await storage.getDashboardStats();
    res.json(stats);
  });

  app.post(api.admin.generateCodes.path, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const amount = Number(req.body?.amount);
    const count = Number(req.body?.count);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100_000_000) {
      return res.status(400).json({ message: "Amount must be a whole number of cents between 1 and 100,000,000." });
    }
    if (!Number.isSafeInteger(count) || count < 1 || count > 100) {
      return res.status(400).json({ message: "Count must be a whole number between 1 and 100." });
    }

    try {
      const codes: string[] = [];
      let attempts = 0;
      while (codes.length < count && attempts < 3) {
        attempts++;
        const batch = Array.from({ length: count - codes.length }, () => ({
          code: `VOUCH-${randomBytes(8).toString("hex").toUpperCase()}`,
          amount,
        }));
        const inserted = await storage.createRedeemCodes(batch);
        codes.push(...inserted.map((code) => code.code));
      }

      if (codes.length !== count) {
        throw new Error("Unable to generate a unique set of redeem codes");
      }
      res.json({ codes });
    } catch (error) {
      console.error("[admin] redeem code generation failed:", error);
      res.status(500).json({ message: "Unable to generate redeem codes right now." });
    }
  });

  // Admin Products (all products including hidden)
  app.get("/api/admin/products", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const products = await storage.getAllProducts();
    res.json(products);
  });

  app.patch("/api/admin/products/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid product ID" });
    const updates: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 200) return res.status(400).json({ message: "Invalid product name" });
      updates.name = name;
    }
    if (req.body?.description !== undefined) {
      if (typeof req.body.description !== "string") return res.status(400).json({ message: "Invalid description" });
      updates.description = req.body.description.trim().slice(0, 5000);
    }
    if (req.body?.image !== undefined) {
      const safeImage = sanitizeImageOrLinkUrl(req.body.image, true);
      if (safeImage === null) return res.status(400).json({ message: "Invalid image URL" });
      updates.image = safeImage;
    }
    if (typeof req.body?.active === "boolean") updates.active = req.body.active;
    if (typeof req.body?.pinned === "boolean") updates.pinned = req.body.pinned;
    if (Object.keys(updates).length === 0) return res.status(400).json({ message: "No valid fields provided" });
    const product = await storage.updateProduct(id, updates as any);
    if (!product) return res.status(404).json({ message: "Product not found" });
    res.json(product);
  });

  app.delete("/api/admin/products/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid product ID" });
    await storage.deleteProduct(id);
    res.json({ success: true });
  });

  app.post("/api/admin/clear-all-data", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    if (process.env.NODE_ENV !== "production") {
      return res.status(403).json({ message: "Full data wipe is only available on the production site." });
    }
    if (req.body?.confirmation !== "ERASE ALL PRODUCTION DATA") {
      return res.status(400).json({ message: "Type ERASE ALL PRODUCTION DATA to confirm." });
    }
    try {
      const deletedUsers = await db.transaction(async (tx: any) => {
        // Clear public app data without touching the user table, migration history,
        // or tables owned by PostgreSQL extensions.
        await tx.execute(sql.raw(`
          DO $wipe$
          DECLARE target_tables text;
          BEGIN
            SELECT string_agg(format('%I.%I', n.nspname, c.relname), ', ' ORDER BY c.relname)
              INTO target_tables
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relkind IN ('r', 'p')
              AND NOT c.relispartition
              AND c.relname NOT IN ('users', '__drizzle_migrations', 'drizzle_migrations')
              AND NOT EXISTS (
                SELECT 1
                FROM pg_depend d
                WHERE d.classid = 'pg_class'::regclass
                  AND d.objid = c.oid
                  AND d.deptype = 'e'
              );

            IF target_tables IS NOT NULL THEN
              EXECUTE 'TRUNCATE TABLE ' || target_tables || ' RESTART IDENTITY';
            END IF;
          END;
          $wipe$;
        `));
        const removedUsers = await tx.delete(users).where(ne(users.role, "admin")).returning({ id: users.id });
        await tx.update(users).set({ balance: 0, protectedBalance: 0 });
        return removedUsers.length;
      });
      await new Promise<void>((resolve) => {
        if (!req.session) return resolve();
        req.session.destroy((error: Error | null) => {
          if (error) console.warn("[admin] session invalidation after data wipe failed");
          resolve();
        });
      });
      res.clearCookie("uc_session");
      res.json({ success: true, deletedUsers });
    } catch (error: any) {
      console.error("[admin] clear-all-data failed:", error?.code || error?.name || "unknown database error");
      if (error?.code === "23503") {
        return res.status(409).json({ message: "The wipe was cancelled because related data could not be safely cleared. No changes were applied." });
      }
      res.status(500).json({ message: "Production data could not be cleared. No changes were applied." });
    }
  });

  app.patch("/api/admin/variants/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid variant ID" });
    const updates: Record<string, unknown> = {};
    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
      if (!name || name.length > 200) return res.status(400).json({ message: "Invalid variant name" });
      updates.name = name;
    }
    if (req.body?.price !== undefined) {
      const price = Number(req.body.price);
      if (!Number.isSafeInteger(price) || price < 0 || price > 100_000_000) return res.status(400).json({ message: "Invalid price" });
      updates.price = price;
    }
    if (req.body?.comparePrice !== undefined) {
      if (req.body.comparePrice === null || req.body.comparePrice === "") {
        updates.comparePrice = null;
      } else {
        const comparePrice = Number(req.body.comparePrice);
        if (!Number.isSafeInteger(comparePrice) || comparePrice < 0 || comparePrice > 100_000_000) return res.status(400).json({ message: "Invalid compare price" });
        updates.comparePrice = comparePrice;
      }
    }
    if (req.body?.minQuantity !== undefined) {
      const minQuantity = Number(req.body.minQuantity);
      if (!Number.isSafeInteger(minQuantity) || minQuantity < 1 || minQuantity > 1000) return res.status(400).json({ message: "Invalid minQuantity" });
      updates.minQuantity = minQuantity;
    }
    if (Object.keys(updates).length === 0) return res.status(400).json({ message: "No valid fields provided" });
    const variant = await storage.updateVariant(id, updates as any);
    if (!variant) return res.status(404).json({ message: "Variant not found" });
    res.json(variant);
  });

  app.delete("/api/admin/variants/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid variant ID" });
    await storage.deleteVariant(id);
    res.json({ success: true });
  });

  app.post("/api/admin/stock", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const variantId = parsePositiveId(req.body?.variantId);
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!variantId || !content || content.length > 50_000) {
      return res.status(400).json({ message: "Valid variantId and content required" });
    }
    const item = await storage.addSingleStockItem(variantId, content);
    res.status(201).json(item);
  });

  app.post("/api/admin/stock/bulk", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const variantId = parsePositiveId(req.body?.variantId);
    const rawContent = typeof req.body?.rawContent === "string" ? req.body.rawContent : "";
    if (!variantId || !rawContent.trim() || rawContent.length > 2_000_000) {
      return res.status(400).json({ message: "Valid variantId and rawContent required" });
    }
    const user = req.user as any;
    const sellerId = user.role === "admin"
      ? (req.body.sellerId ? parsePositiveId(req.body.sellerId) ?? undefined : undefined)
      : Number(user.id);
    const result = await storage.addStockItems(variantId, rawContent, sellerId);
    res.json({ addedCount: result.added, skippedCount: result.skipped });
  });

  app.post(
    "/api/admin/stock/license-file",
    express.text({
      type: ["text/plain", "text/csv", "application/octet-stream"],
      limit: `${MAX_LICENSE_FILE_BYTES}b`,
    }),
    async (req, res) => {
      if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
      try {
        const variantId = Number(req.query.variantId);
        if (!Number.isInteger(variantId) || variantId <= 0) {
          return res.status(400).json({ message: "A valid variantId is required" });
        }
        const keys = parseLicenseKeyFile(req.body);
        const result = await storage.addStockItems(variantId, keys.join("\n\n"));
        res.json({
          addedCount: result.added,
          skippedCount: result.skipped,
          keyCount: keys.length,
        });
      } catch (error: any) {
        res.status(400).json({ message: error?.message ?? "Invalid license-key file" });
      }
    },
  );

  app.get("/api/telegram/config", async (_req, res) => {
    try {
      const config = await getTelegramDropsConfig();
      res.json(toPublicTelegramDropsConfig(config));
    } catch (error) {
      console.error("[telegram] public config lookup failed:", error instanceof Error ? error.message : "unknown error");
      res.status(503).json({ message: "Telegram configuration is temporarily unavailable." });
    }
  });

  app.get("/api/admin/telegram-drops/config", requireAdmin, async (_req, res) => {
    try {
      const config = await getTelegramDropsConfig();
      const botTokenConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN ?? process.env.BOT_TOKEN);
      res.json({ config, botTokenConfigured });
    } catch (error) {
      console.error("[admin] Telegram drops config lookup failed:", error instanceof Error ? error.message : "unknown error");
      res.status(503).json({ message: "Telegram drops configuration is temporarily unavailable." });
    }
  });

  app.put("/api/admin/telegram-drops/config", requireAdmin, async (req, res) => {
    try {
      const updated = await saveTelegramDropsConfig(req.body);
      const botTokenConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN ?? process.env.BOT_TOKEN);
      res.json({ config: updated, botTokenConfigured });
    } catch (error: any) {
      if (error?.name === "ZodError") {
        const firstIssue = error.issues?.[0];
        return res.status(400).json({
          message: firstIssue?.message || "Invalid Telegram drops configuration.",
          issues: error.issues,
        });
      }
      console.error("[admin] Telegram drops config save failed:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Could not save Telegram drops configuration." });
    }
  });

  app.post("/api/admin/telegram-drops/test-connection", requireAdmin, async (_req, res) => {
    try {
      const status = await inspectDropsChannelStatus();
      res.json(status);
    } catch (error) {
      console.error("[admin] Telegram connection check failed:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ connected: false, error: "Unable to inspect Telegram channel status." });
    }
  });

  app.post("/api/admin/telegram-drops/broadcast", requireAdmin, async (req, res) => {
    try {
      const schema = z.object({
        message: z.string().trim().min(1, "Message is required").max(3500, "Message must be 3,500 characters or fewer"),
        buttonLabel: z.string().trim().max(40).optional(),
        buttonUrl: z.string().trim().max(300).optional(),
        silent: z.boolean().optional(),
        protectContent: z.boolean().optional(),
        pin: z.boolean().optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message || "Invalid broadcast payload." });
      }
      if (parsed.data.buttonUrl && !/^https?:\/\//i.test(parsed.data.buttonUrl) && !/^tg:\/\//i.test(parsed.data.buttonUrl)) {
        return res.status(400).json({ message: "Button URL must start with http://, https://, or tg://" });
      }

      const result = await postToDropsChannel(parsed.data);
      if (!result.ok) {
        return res.status(400).json({ message: result.error });
      }

      const history = await appendBroadcastHistory({
        id: randomBytes(8).toString("hex"),
        message: parsed.data.message,
        buttonLabel: parsed.data.buttonLabel || undefined,
        buttonUrl: parsed.data.buttonUrl || undefined,
        channelId: result.chatId,
        messageId: result.messageId,
        pinned: Boolean(parsed.data.pin),
        sentAt: new Date().toISOString(),
        sentBy: (req.user as any)?.email || (req.user as any)?.username || "admin",
      });

      res.json({ ok: true, chatId: result.chatId, messageId: result.messageId, broadcastHistory: history });
    } catch (error) {
      console.error("[admin] Telegram channel broadcast failed:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to broadcast message to Telegram channel." });
    }
  });

  app.get("/api/admin/telegram-drops", requireAdmin, async (req, res) => {
    try {
      await ensureDropSchema();
      const filter = typeof req.query.filter === "string" ? req.query.filter : "all";
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";

      const summaryRes = await pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE claimed_by IS NULL AND claimed_chat_id IS NULL)::int AS available,
          COUNT(*) FILTER (WHERE claimed_by IS NOT NULL OR claimed_chat_id IS NOT NULL)::int AS claimed
        FROM telegram_license_drops
      `);

      const conditions: string[] = [];
      const params: any[] = [];
      if (filter === "available") {
        conditions.push("claimed_by IS NULL AND claimed_chat_id IS NULL");
      } else if (filter === "claimed") {
        conditions.push("(claimed_by IS NOT NULL OR claimed_chat_id IS NOT NULL)");
      }
      if (q) {
        params.push(`%${q}%`);
        conditions.push(`(license_key ILIKE $${params.length} OR COALESCE(claimed_chat_id, '') ILIKE $${params.length})`);
      }
      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

      const itemsRes = await pool.query(
        `SELECT
           id,
           license_key AS "licenseKey",
           created_by_chat_id AS "createdByChatId",
           claimed_chat_id AS "claimedChatId",
           claimed_at AS "claimedAt",
           created_at AS "createdAt"
         FROM telegram_license_drops
         ${whereClause}
         ORDER BY (claimed_by IS NULL AND claimed_chat_id IS NULL) DESC, id DESC
         LIMIT 150`,
        params,
      );

      const broadcastHistory = await getBroadcastHistory();
      res.json({
        ...(summaryRes.rows[0] ?? { total: 0, available: 0, claimed: 0 }),
        items: itemsRes.rows,
        broadcastHistory,
      });
    } catch (error) {
      console.error("[admin] Telegram drop inventory lookup failed:", error instanceof Error ? error.message : "unknown error");
      res.status(503).json({ message: "Drop inventory is temporarily unavailable." });
    }
  });

  app.post(
    "/api/admin/telegram-drops",
    requireAdmin,
    express.text({
      type: ["text/plain", "text/csv", "application/octet-stream"],
      limit: `${MAX_LICENSE_FILE_BYTES}b`,
    }),
    async (req, res) => {
      const rawText =
        typeof req.body === "string"
          ? req.body
          : req.body && typeof req.body === "object" && typeof (req.body as any).text === "string"
            ? (req.body as any).text
            : null;
      if (rawText === null) {
        return res.status(400).json({ message: "Upload a .txt/.csv file or paste one drop per line." });
      }
      const announceOverride =
        req.query.announce === "1" ||
        req.query.announce === "true" ||
        Boolean(req.body && typeof req.body === "object" && (req.body as any).announce === true);

      let keys: string[];
      try {
        keys = parseLicenseKeyFile(rawText);
      } catch (error) {
        return res.status(400).json({
          message: error instanceof Error ? error.message : "Invalid drop file.",
        });
      }
      try {
        await ensureDropSchema();
        const result = await pool.query(
          `INSERT INTO telegram_license_drops (license_key, created_by)
           SELECT DISTINCT value, $2::integer
           FROM unnest($1::text[]) AS input(value)
           ON CONFLICT (license_key) DO NOTHING
           RETURNING id`,
          [keys, Number((req.user as any).id)],
        );
        const addedCount = result.rowCount ?? 0;
        const stockRes = await pool.query(
          `SELECT COUNT(*)::int AS available FROM telegram_license_drops WHERE claimed_by IS NULL AND claimed_chat_id IS NULL`,
        );
        const availableCount = Number(stockRes.rows[0]?.available ?? 0);

        let announced = false;
        let announceError: string | undefined;
        if (addedCount > 0) {
          const cfg = await getTelegramDropsConfig();
          if (announceOverride || cfg.autoPostRestock) {
            if (announceOverride && !cfg.autoPostRestock) {
              const postRes = await postToDropsChannel({
                message: renderTelegramTemplate(cfg.autoPostTemplate, {
                  brandName: cfg.brandName,
                  addedCount,
                  availableCount,
                  keyword: cfg.requiredNameKeyword,
                  claimLimit: cfg.claimLimitPerWindow,
                  windowHours: cfg.claimWindowHours,
                  dailyReward: `$${(cfg.dailyRewardCents / 100).toFixed(2)}`,
                  referralBonus: `$${(cfg.dailyReferralStartBonusCents / 100).toFixed(2)}`,
                }),
              });
              announced = postRes.ok;
              if (!postRes.ok) announceError = postRes.error;
            } else {
              const postRes = await autoPostRestockAnnouncement(addedCount, availableCount);
              announced = Boolean(postRes?.ok);
              if (postRes && !postRes.ok) announceError = postRes.error;
            }
          }
        }

        res.json({
          addedCount,
          skippedCount: keys.length - addedCount,
          keyCount: keys.length,
          availableCount,
          announced,
          announceError,
        });
      } catch (error: any) {
        console.error(
          "[admin] Telegram drop upload failed:",
          error?.code || error?.name || "unknown error",
          error instanceof Error ? error.message : "",
        );
        res.status(503).json({ message: "Drops could not be uploaded right now." });
      }
    },
  );

  app.delete("/api/admin/telegram-drops/:id", requireAdmin, async (req, res) => {
    try {
      await ensureDropSchema();
      const dropId = Number(req.params.id);
      if (!Number.isInteger(dropId) || dropId <= 0) {
        return res.status(400).json({ message: "Invalid drop ID." });
      }
      const deleted = await pool.query(
        `DELETE FROM telegram_license_drops
         WHERE id = $1 AND claimed_by IS NULL AND claimed_chat_id IS NULL
         RETURNING id`,
        [dropId],
      );
      if (deleted.rowCount === 0) {
        return res.status(404).json({ message: "Unclaimed drop not found (already claimed drops cannot be individually deleted)." });
      }
      res.json({ ok: true, id: dropId });
    } catch (error) {
      console.error("[admin] Telegram drop delete failed:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Could not delete drop." });
    }
  });

  app.post("/api/admin/telegram-drops/clear", requireAdmin, async (req, res) => {
    try {
      await ensureDropSchema();
      const scope = req.body?.scope;
      if (scope !== "claimed" && scope !== "unclaimed" && scope !== "all") {
        return res.status(400).json({ message: "Scope must be claimed, unclaimed, or all." });
      }
      let deletedCount = 0;
      if (scope === "unclaimed") {
        const resDel = await pool.query(
          `DELETE FROM telegram_license_drops WHERE claimed_by IS NULL AND claimed_chat_id IS NULL`,
        );
        deletedCount = resDel.rowCount ?? 0;
      } else if (scope === "claimed") {
        await pool.query(
          `DELETE FROM telegram_license_claims WHERE drop_id IN (SELECT id FROM telegram_license_drops WHERE claimed_by IS NOT NULL OR claimed_chat_id IS NOT NULL)`,
        );
        const resDel = await pool.query(
          `DELETE FROM telegram_license_drops WHERE claimed_by IS NOT NULL OR claimed_chat_id IS NOT NULL`,
        );
        deletedCount = resDel.rowCount ?? 0;
      } else {
        await pool.query(`DELETE FROM telegram_license_claims`);
        const resDel = await pool.query(`DELETE FROM telegram_license_drops`);
        deletedCount = resDel.rowCount ?? 0;
      }
      res.json({ ok: true, deletedCount });
    } catch (error) {
      console.error("[admin] Telegram drops bulk clear failed:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Could not clear drops." });
    }
  });

  app.get("/api/admin/stock/:variantId", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const variantId = parsePositiveId(req.params.variantId);
    if (!variantId) return res.status(400).json({ message: "Invalid variant ID" });
    const items = await storage.getStockItems(variantId);
    res.json(items);
  });

  app.delete("/api/admin/stock/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid stock item ID" });
    await storage.deleteStockItem(id);
    res.json({ success: true });
  });

  // Admin - Get all orders (staff workers use /api/worker/orders)
  app.get("/api/admin/orders", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const isAdmin = (req.user as any).role === "admin";
    const allOrders = await storage.getAllOrders({ includeUserEmail: isAdmin });
    res.json(allOrders);
  });

  // Worker order feed. Keep this separate from the admin route so the worker
  // dashboard does not depend on an admin-only URL or admin action handlers.
  app.get("/api/worker/orders", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    try {
      const isAdmin = (req.user as any).role === "admin";
      res.json(await storage.getAllOrders({ includeUserEmail: isAdmin }));
    } catch (error) {
      console.error("[worker orders] failed to load:", error);
      res.status(500).json({ message: "Unable to load orders right now." });
    }
  });

  // Admin only - Get all users
  app.get("/api/admin/users", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const allUsers = await storage.getAllUsers();
    res.json(allUsers.map(u => toPublicUser(u as any)));
  });

  app.get("/api/admin/users/:id/history", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) return res.status(400).json({ message: "Invalid user." });
    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found." });
    const balanceHistory = await db.select({
      id: transactions.id,
      amount: transactions.amount,
      type: transactions.type,
      description: transactions.description,
      paymentMethod: transactions.paymentMethod,
      createdAt: transactions.createdAt,
    }).from(transactions).where(eq(transactions.userId, userId))
      .orderBy(desc(transactions.createdAt)).limit(100);
    const orderResult = await db.execute(sql`SELECT o.id, o.order_id AS "orderId", o.status, o.total,
      o.payment_method AS "paymentMethod", o.created_at AS "createdAt",
      COALESCE(json_agg(json_build_object(
        'type', oi.item_type,
        'name', COALESCE(p.name, cb.name, a.bank_name,
          CASE WHEN oi.item_type='card' THEN 'Card' WHEN oi.item_type='ach' THEN 'Bank' ELSE 'Item' END),
        'quantity', oi.quantity
      )) FILTER (WHERE oi.id IS NOT NULL), '[]'::json) AS items
      FROM orders o
      LEFT JOIN order_items oi ON oi.order_id=o.id
      LEFT JOIN variants v ON v.id=oi.variant_id
      LEFT JOIN products p ON p.id=v.product_id
      LEFT JOIN cards c ON c.id=oi.card_id
      LEFT JOIN card_bases cb ON cb.id=c.base_id
      LEFT JOIN achs a ON a.id=oi.ach_id
      WHERE o.user_id=${userId}
      GROUP BY o.id ORDER BY o.created_at DESC LIMIT 100`);
    res.json({ balanceHistory, orderHistory: (orderResult as any).rows });
  });

  app.get("/api/admin/profits", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const result = await db.execute(sql`SELECT
      seller.id AS "sellerId", seller.username,
      o.order_id AS "orderId", o.created_at AS "createdAt", o.total AS "orderTotal",
      oi.item_type AS "itemType", oi.price, oi.quantity,
      SUM(oi.price * oi.quantity) OVER (PARTITION BY o.id) AS "orderSubtotal",
      COALESCE(p.name, cb.name, CASE WHEN oi.item_type='ach' THEN 'Bank item'
        WHEN oi.item_type='card' THEN 'Card' ELSE 'Log' END) AS "itemName"
      FROM order_items oi
      JOIN orders o ON o.id=oi.order_id
      LEFT JOIN stock_items si ON si.id=oi.stock_item_id
      LEFT JOIN variants v ON v.id=oi.variant_id
      LEFT JOIN products p ON p.id=v.product_id
      LEFT JOIN cards c ON c.id=oi.card_id
      LEFT JOIN card_bases cb ON cb.id=c.base_id
      LEFT JOIN users card_creator ON card_creator.id=cb.created_by_id
      LEFT JOIN LATERAL (
        SELECT seller_id FROM achs
        WHERE id=oi.ach_id OR (oi.ach_id IS NULL AND oi.item_type='ach' AND full_item=o.delivery_content)
        ORDER BY id LIMIT 1
      ) a ON true
      JOIN users seller ON seller.id=COALESCE(
        si.seller_id, cb.owner_id,
        CASE WHEN card_creator.role <> 'admin' THEN cb.created_by_id END,
        a.seller_id
      ) AND seller.role <> 'admin'
      WHERE o.status IN ('fulfilled','delivering','replaced')
      ORDER BY o.created_at DESC`);
    const sellers = new Map<number, any>();
    for (const raw of (result as any).rows) {
      const orderSubtotal = Number(raw.orderSubtotal);
      if (orderSubtotal <= 0) continue;
      const allocatedCents = Math.round(Number(raw.orderTotal) * (Number(raw.price) * Number(raw.quantity)) / orderSubtotal);
      const sellerShareCents = Math.floor(allocatedCents / 2);
      const row = sellers.get(Number(raw.sellerId)) ?? {
        sellerId: Number(raw.sellerId), username: raw.username, sales: 0,
        grossCents: 0, sellerProfitCents: 0, platformShareCents: 0, items: [],
      };
      row.sales += Number(raw.quantity);
      row.grossCents += allocatedCents;
      row.sellerProfitCents += sellerShareCents;
      row.platformShareCents += allocatedCents - sellerShareCents;
      row.items.push({
        orderId: raw.orderId, itemType: raw.itemType, itemName: raw.itemName,
        quantity: Number(raw.quantity), createdAt: raw.createdAt,
        allocatedCents, sellerProfitCents: sellerShareCents,
      });
      sellers.set(row.sellerId, row);
    }
    res.json(Array.from(sellers.values()).sort((a, b) => b.sellerProfitCents - a.sellerProfitCents));
  });

  // Old Admin Orders (keeping for backward compat)
  app.get("/api/admin/orders-old", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const orders = await storage.getAllOrders();
    res.json(orders);
  });

  app.post("/api/admin/orders/:id/refund", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const order = await storage.refundOrder(Number(req.params.id));
    res.json(order);
  });

  app.post("/api/admin/orders/:id/replace", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const order = await storage.replaceOrder(Number(req.params.id));
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.patch("/api/admin/users/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const targetId = parsePositiveId(req.params.id);
    if (!targetId) return res.status(400).json({ message: "Invalid user ID" });
    const target = await storage.getUser(targetId);
    if (!target) return res.status(404).json({ message: "User not found" });
    if (target.id === (req.user as any).id) return res.status(403).json({ message: "Cannot modify your own account" });

    const updates: Partial<{ isBanned: boolean; role: "user" | "admin"; email: string }> = {};
    if (req.body?.isBanned !== undefined) {
      if (typeof req.body.isBanned !== "boolean") return res.status(400).json({ message: "isBanned must be a boolean" });
      if (req.body.isBanned && isConfiguredAdminEmail(target.email)) {
        return res.status(403).json({ message: "Protected admin account cannot be banned" });
      }
      updates.isBanned = req.body.isBanned;
    }
    if (req.body?.role !== undefined) {
      if (!["user", "admin"].includes(req.body.role)) return res.status(400).json({ message: "Invalid role" });
      if (req.body.role !== "admin" && isConfiguredAdminEmail(target.email)) {
        return res.status(403).json({ message: "Protected admin account cannot be demoted" });
      }
      updates.role = req.body.role;
    }
    if (req.body?.email !== undefined) {
      const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
      if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ message: "Invalid email address" });
      }
      updates.email = email;
    }
    if (Object.keys(updates).length === 0) return res.status(400).json({ message: "No valid fields provided" });

    const user = await storage.updateUser(targetId, updates);
    if (updates.isBanned === true) {
      await revokeUserSessions(targetId);
    }
    res.json(toPublicUser(user as any));
  });

  app.post("/api/admin/users/:id/balance", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const targetId = parsePositiveId(req.params.id);
    const amount = Number(req.body?.amount);
    if (!targetId || !Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 100_000_000) {
      return res.status(400).json({ message: "Enter a valid non-zero integer amount in cents." });
    }
    const existing = await storage.getUser(targetId);
    if (!existing) return res.status(404).json({ message: "User not found" });
    if (existing.balance + amount < 0) {
      return res.status(400).json({ message: "Adjustment would result in a negative balance." });
    }
    const user = await storage.updateUserBalance(targetId, amount);
    if (amount > 0) {
      await storage.updateProtectedBalance(targetId, amount);
    }
    await storage.createTransaction(targetId, amount, "admin_adjustment", "Admin balance adjustment");
    res.json(toPublicUser(user as any));
  });

  // Set user balance to an absolute value
  app.post("/api/admin/users/:id/set-balance", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = parsePositiveId(req.params.id);
    const balanceDollars = Number(req.body?.balance);
    if (!userId || !Number.isFinite(balanceDollars) || balanceDollars < 0 || balanceDollars > 1_000_000) {
      return res.status(400).json({ message: "Enter a valid balance between $0.00 and $1,000,000.00" });
    }
    const newBalance = Math.round(balanceDollars * 100); // dollars → cents
    const existing = await storage.getUser(userId);
    if (!existing) return res.status(404).json({ message: "User not found" });
    const delta = newBalance - existing.balance;
    await db.update(users).set({ balance: newBalance } as any).where(eq(users.id, userId));
    await storage.createTransaction(userId, delta, "admin_adjustment", `Admin set balance to $${(newBalance / 100).toFixed(2)}`);
    const updated = await storage.getUser(userId);
    res.json(toPublicUser(updated as any));
  });

  // Set user role (promote/demote admin)
  app.post("/api/admin/users/:id/set-role", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = parsePositiveId(req.params.id);
    const { role } = req.body ?? {};
    if (!userId || !["user", "admin"].includes(role)) return res.status(400).json({ message: "Invalid role" });
    if (userId === (req.user as any).id) return res.status(403).json({ message: "Cannot modify your own role" });
    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    if (role !== "admin" && isConfiguredAdminEmail(target.email)) {
      return res.status(403).json({ message: "Protected admin account cannot be demoted" });
    }
    await db.update(users).set({ role } as any).where(eq(users.id, userId));
    const updated = await storage.getUser(userId);
    res.json(toPublicUser(updated as any));
  });

  // Toggle worker status
  app.post("/api/admin/users/:id/set-worker", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const userId = parsePositiveId(req.params.id);
    if (!userId || typeof req.body?.isWorker !== "boolean") {
      return res.status(400).json({ message: "Valid userId and boolean isWorker required" });
    }
    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });
    await db.update(users).set({ isWorker: Boolean(req.body.isWorker) } as any).where(eq(users.id, userId));
    const updated = await storage.getUser(userId);
    res.json(toPublicUser(updated as any));
  });

  // Admin - Set a user's password
  app.patch("/api/admin/users/:id/password", passwordChangeLimiter, async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const userId = parsePositiveId(req.params.id);
    const { newPassword } = req.body ?? {};
    if (!userId) {
      return res.status(400).json({ message: "Invalid user" });
    }
    if (typeof newPassword !== "string" || newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > 512) {
      return res.status(400).json({ message: `Password must be between ${MIN_PASSWORD_LENGTH} and 512 characters` });
    }

    const target = await storage.getUser(userId);
    if (!target) return res.status(404).json({ message: "User not found" });

    const hashed = await hashPassword(newPassword);
    await storage.updateUser(userId, { password: hashed });
    await revokeUserSessions(userId);
    console.info(`[security] admin ${(req.user as any).id} changed password for user ${userId}`);
    res.json({ success: true });
  });

  // Admin: get crypto addresses for a user
  app.get("/api/admin/users/:id/crypto-addresses", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const addresses = await storage.getCryptoAddresses(Number(req.params.id));
    res.json(addresses);
  });

  // Admin: set crypto address for a user
  app.post("/api/admin/users/:id/crypto-addresses", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { currency, address } = req.body;
    if (!currency || !address) return res.status(400).json({ message: "currency and address required" });
    const result = await storage.setCryptoAddress(Number(req.params.id), currency, address);
    res.json(result);
  });

  // User: get own crypto addresses
  app.get("/api/user/crypto-addresses", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const addresses = await storage.getCryptoAddresses(userId);
    res.json(addresses);
  });

  // Admin Balance Codes (list)
  app.get("/api/admin/codes", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const codes = await storage.getAllRedeemCodes();
    res.json(codes);
  });

  // === DISCOUNT CODES ===

  // Validate a discount code (authenticated users)
  app.post("/api/discount/validate", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const code = typeof req.body?.code === "string" ? req.body.code.trim().toUpperCase() : "";
      const cartTotal = Number(req.body?.cartTotal);
      if (!code || code.length > 64) return res.status(400).json({ message: "Code required" });
      if (!Number.isSafeInteger(cartTotal) || cartTotal < 0) return res.status(400).json({ message: "Invalid cart total" });

      const [dc] = await db.select().from(discountCodes)
        .where(eq(discountCodes.code, code));

      if (!dc || !dc.isActive) return res.status(404).json({ message: "Invalid or inactive code" });
      if (dc.expiresAt && new Date(dc.expiresAt) < new Date()) return res.status(400).json({ message: "This code has expired" });
      if (dc.maxUses !== null && dc.usedCount >= dc.maxUses) return res.status(400).json({ message: "This code has reached its usage limit" });
      if (dc.minOrder && cartTotal < dc.minOrder) {
        return res.status(400).json({ message: `Minimum order of $${(dc.minOrder / 100).toFixed(2)} required` });
      }

      const discountAmount = dc.type === "percent"
        ? Math.round(cartTotal * dc.value / 100)
        : Math.min(dc.value, cartTotal);

      res.json({ id: dc.id, code: dc.code, type: dc.type, value: dc.value, discountAmount });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // Admin: list discount codes
  app.get("/api/admin/discount-codes", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const all = await db.select().from(discountCodes).orderBy(desc(discountCodes.createdAt));
    res.json(all);
  });

  // Admin: create discount code
  app.post("/api/admin/discount-codes", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    try {
      const { code, type, value, minOrder, maxUses, expiresAt } = req.body ?? {};
      const cleanCode = typeof code === "string" ? code.trim().toUpperCase() : "";
      if (!cleanCode || cleanCode.length > 64 || !type || value === undefined || value === null || value === "") {
        return res.status(400).json({ message: "Code, type, and value required" });
      }
      if (!["percent", "fixed"].includes(type)) return res.status(400).json({ message: "Type must be percent or fixed" });
      const parsedValue = type === "fixed" ? Math.round(Number(value) * 100) : Math.floor(Number(value));
      if (!Number.isSafeInteger(parsedValue) || parsedValue < 1 || (type === "percent" && parsedValue > 100) || (type === "fixed" && parsedValue > 100_000_000)) {
        return res.status(400).json({ message: type === "percent" ? "Percent must be 1–100" : "Fixed discount must be positive" });
      }
      const parsedMinOrder = minOrder ? Math.round(Number(minOrder) * 100) : 0;
      if (!Number.isSafeInteger(parsedMinOrder) || parsedMinOrder < 0) {
        return res.status(400).json({ message: "Minimum order must be non-negative" });
      }
      const parsedMaxUses = maxUses !== undefined && maxUses !== null && maxUses !== "" ? Number(maxUses) : null;
      if (parsedMaxUses !== null && (!Number.isSafeInteger(parsedMaxUses) || parsedMaxUses < 1)) {
        return res.status(400).json({ message: "Max uses must be a positive integer" });
      }
      let parsedExpiresAt: Date | null = null;
      if (expiresAt) {
        const d = new Date(expiresAt);
        if (Number.isNaN(d.getTime())) return res.status(400).json({ message: "Invalid expiration date" });
        parsedExpiresAt = d;
      }

      const [dc] = await db.insert(discountCodes).values({
        code: cleanCode,
        type,
        value: parsedValue,
        minOrder: parsedMinOrder,
        maxUses: parsedMaxUses,
        expiresAt: parsedExpiresAt,
      }).returning();
      res.status(201).json(dc);
    } catch (e: any) {
      if (e.code === "23505") return res.status(400).json({ message: "A code with that name already exists" });
      res.status(400).json({ message: e.message });
    }
  });

  // Admin: toggle active / delete discount code
  app.patch("/api/admin/discount-codes/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id || typeof req.body?.isActive !== "boolean") return res.status(400).json({ message: "Invalid request" });
    const [dc] = await db.update(discountCodes).set({ isActive: req.body.isActive }).where(eq(discountCodes.id, id)).returning();
    res.json(dc);
  });

  app.delete("/api/admin/discount-codes/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') return res.status(401).json({ message: "Unauthorized" });
    const id = parsePositiveId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid ID" });
    await db.delete(discountCodes).where(eq(discountCodes.id, id));
    res.json({ success: true });
  });

  // Admin Announcements
  app.get("/api/admin/announcements", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const announcements = await storage.getAllAnnouncements();
    res.json(announcements);
  });

  app.get("/api/admin/announcements/config", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const bannerColor = await storage.getSetting("announcement_banner_color", "#5a0000");
    res.json({ bannerColor });
  });

  app.patch("/api/admin/announcements/config", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const bannerColor = typeof req.body.bannerColor === "string"
      ? req.body.bannerColor.trim().toLowerCase()
      : "";
    if (!/^#[0-9a-f]{6}$/.test(bannerColor)) {
      return res.status(400).json({ message: "Banner color must be a 6-digit hex color." });
    }
    await storage.setSetting("announcement_banner_color", bannerColor);
    res.json({ bannerColor });
  });

  app.post("/api/admin/announcements", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const content = typeof req.body.content === "string" ? req.body.content.trim() : "";
    if (!content) return res.status(400).json({ message: "Announcement message is required" });
    if (content.length > 300) return res.status(400).json({ message: "Announcement message must be 300 characters or fewer" });

    const link = typeof req.body.link === "string" ? req.body.link.trim() : "";
    if (link) {
      try {
        const parsedLink = new URL(link);
        if (!["http:", "https:"].includes(parsedLink.protocol)) {
          return res.status(400).json({ message: "Announcement links must use http or https" });
        }
      } catch {
        return res.status(400).json({ message: "Announcement link must be a valid URL" });
      }
    }

    const payload = {
      content,
      ...(link ? { link } : {}),
      ...(typeof req.body.active === "boolean" ? { active: req.body.active } : {}),
    };
    const parsed = insertAnnouncementSchema.safeParse(payload);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0]?.message || "Invalid announcement" });
    }
    const announcement = await storage.createAnnouncement(parsed.data);
    res.status(201).json(announcement);
  });

  app.patch("/api/admin/announcements/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    if (typeof req.body.active !== "boolean") {
      return res.status(400).json({ message: "Active status must be a boolean" });
    }
    const announcement = await storage.updateAnnouncement(Number(req.params.id), { active: req.body.active });
    if (!announcement) return res.status(404).json({ message: "Announcement not found" });
    res.json(announcement);
  });

  app.delete("/api/admin/announcements/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    await storage.deleteAnnouncement(Number(req.params.id));
    res.json({ success: true });
  });

  // Admin Logs
  app.get("/api/admin/logs", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const logs = await storage.getAdminLogs();
    res.json(logs);
  });

  // Image Upload (Admin only)
  app.post("/api/upload", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const validated = validateImageUpload(req.body?.data);
    if (!validated) {
      return res.status(400).json({ message: "Upload a PNG, JPEG, or WebP image smaller than 4 MB" });
    }
    const filename = `image-${randomBytes(12).toString("hex")}.${validated.extension}`;
    const image = await storage.uploadImage(filename, validated.mimeType, validated.data);
    res.status(201).json({ id: image.id, url: `/api/images/${image.id}` });
  });

  // Serve uploaded images
  app.get("/api/images/:id", async (req, res) => {
    const image = await storage.getImage(Number(req.params.id));
    if (!image) return res.status(404).json({ message: "Image not found" });
    
    const buffer = Buffer.from(image.data, "base64");
    const safeImage = imageSignatures.find((candidate) => candidate.mimeType === image.mimeType && candidate.matches(buffer));
    if (!safeImage) return res.status(404).json({ message: "Image not found" });
    res.setHeader("Content-Type", safeImage.mimeType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.send(buffer);
  });

  // Cards
  // === CARD BASES ===
  app.get("/api/card-bases", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const user = req.user as any;
    if (user?.role === "admin") {
      return res.json(await storage.getCardBasesWithCount());
    }
    if (user?.isWorker) {
      return res.json(await storage.getCardBasesWithCount(Number(user.id)));
    }

    // Customers need only names and available counts; avoid seller metadata
    // columns here so older card-base schemas can still serve the catalog.
    const result = await db.execute(sql`
      SELECT cb.id, cb.name,
             COUNT(c.id) FILTER (WHERE c.is_sold = false) AS count
      FROM card_bases cb
      LEFT JOIN cards c ON c.base_id = cb.id
      GROUP BY cb.id, cb.name
      HAVING COUNT(c.id) FILTER (WHERE c.is_sold = false) > 0
      ORDER BY cb.name
    `);
    res.json((result.rows as any[]).map((base) => ({
      id: Number(base.id),
      name: base.name,
      count: Number(base.count),
    })));
  });

  app.post("/api/admin/card-bases", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const { name, refundable } = req.body;
    const sellerName = typeof req.body.sellerName === "string" ? req.body.sellerName.trim() : "";
    if (sellerName.length > 60) return res.status(400).json({ message: "Seller name must be 60 characters or fewer" });
    if (!name?.trim()) return res.status(400).json({ message: "Name required" });
    try {
      const user = req.user as any;
      const ownerId = user.role === "admin" ? undefined : Number(user.id);
      if (ownerId !== undefined) {
        const ownedBases = await storage.getCardBasesWithCount(ownerId);
        if (ownedBases.length >= 1) {
          return res.status(409).json({ message: "Workers can only create one card base" });
        }
      }
      const base = await storage.createCardBase(name.trim(), Boolean(refundable), ownerId, Number(user.id), sellerName || undefined);
      res.status(201).json(base);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.post("/api/worker/card-bases", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any)?.isWorker !== true) {
      return res.status(403).json({ message: "Worker access required" });
    }
    const { name, refundable } = req.body;
    const sellerName = typeof req.body.sellerName === "string" ? req.body.sellerName.trim() : "";
    if (sellerName.length > 60) return res.status(400).json({ message: "Seller name must be 60 characters or fewer" });
    if (!name?.trim()) return res.status(400).json({ message: "Name required" });
    try {
      const ownerId = Number((req.user as any).id);
      const ownedBases = await storage.getCardBasesWithCount(ownerId);
      if (ownedBases.length >= 1) {
        return res.status(409).json({ message: "Workers can only create one card base" });
      }
      const base = await storage.createCardBase(name.trim(), Boolean(refundable), ownerId, ownerId, sellerName || undefined);
      res.status(201).json(base);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.get("/api/worker/card-bases", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any)?.isWorker !== true) {
      return res.status(403).json({ message: "Worker access required" });
    }
    const bases = await storage.getCardBasesWithCount(Number((req.user as any).id));
    res.json(bases.map((base: any) => ({ ...base, revenue: base.profit })));
  });

  app.patch("/api/admin/card-bases/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { name, refundable } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "Name required" });
    const sellerName = typeof req.body.sellerName === "string" ? req.body.sellerName.trim() : undefined;
    if (sellerName !== undefined && sellerName.length > 60) return res.status(400).json({ message: "Seller name must be 60 characters or fewer" });
    const hasHrPercent = req.body.hrPercent !== undefined;
    const hrPercent = Number(req.body.hrPercent);
    if (hasHrPercent && (!Number.isFinite(hrPercent) || !Number.isInteger(hrPercent) || hrPercent < 0 || hrPercent > 100)) {
      return res.status(400).json({ message: "Valid rate must be a whole number from 0 to 100" });
    }
    try {
      const base = await storage.updateCardBase(
        Number(req.params.id),
        name.trim(),
        typeof refundable === "boolean" ? refundable : undefined,
        hasHrPercent ? hrPercent : undefined,
        sellerName,
      );
      res.json(base);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.patch("/api/admin/card-bases/:id/price", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const baseId = Number(req.params.id);
    const priceCents = Number(req.body?.priceCents);
    if (!Number.isSafeInteger(baseId) || baseId < 1 ||
      !Number.isSafeInteger(priceCents) || priceCents < 1 || priceCents > 100000000) {
      return res.status(400).json({ message: "Enter a card price between $0.01 and $1,000,000.00." });
    }
    const [base] = await db.select({ id: cardBases.id }).from(cardBases).where(eq(cardBases.id, baseId));
    if (!base) return res.status(404).json({ message: "Card base not found." });
    const updated = await db.update(cards)
      .set({ price: priceCents })
      .where(and(eq(cards.baseId, baseId), eq(cards.isSold, false)))
      .returning({ id: cards.id });
    res.json({ baseId, updatedCount: updated.length, priceCents });
  });

  app.patch("/api/worker/card-bases/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any)?.isWorker !== true) {
      return res.status(403).json({ message: "Worker access required" });
    }
    const sellerName = typeof req.body.sellerName === "string" ? req.body.sellerName.trim() : "";
    if (sellerName.length > 60) return res.status(400).json({ message: "Seller name must be 60 characters or fewer" });
    try {
      const id = Number(req.params.id);
      const [ownedBase] = await db.select({ id: cardBases.id, name: cardBases.name })
        .from(cardBases)
        .where(and(eq(cardBases.id, id), eq(cardBases.ownerId, Number((req.user as any).id))));
      if (!ownedBase) return res.status(404).json({ message: "Base not found" });
      const base = await storage.updateCardBase(id, ownedBase.name, undefined, undefined, sellerName || "");
      res.json(base);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.delete("/api/admin/card-bases/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    try {
      await storage.deleteCardBase(Number(req.params.id));
      res.json({ ok: true });
    } catch (e: any) {
      const hasCardHistory = String(e?.message ?? "").includes("card records");
      res.status(hasCardHistory ? 409 : 400).json({ message: e.message });
    }
  });

  app.get("/api/admin/card-bases/:id/cards", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const requestedBaseId = Number(req.params.id);
    const user = req.user as any;
    if (user.role !== "admin") {
      const [ownedBase] = await db.select({ id: cardBases.id })
        .from(cardBases)
        .where(and(eq(cardBases.id, requestedBaseId), eq(cardBases.ownerId, Number(user.id))));
      if (!ownedBase) return res.status(403).json({ message: "You do not own this base" });
    }
    const cards = await storage.getCardsByBase(requestedBaseId);
    res.json(cards);
  });

  app.get("/api/cards", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const baseId = req.query.baseId ? Number(req.query.baseId) : null;
    const user = req.user as any;
    let baseFilter = baseId ? sql`AND c.base_id = ${baseId}` : sql``;
    if (user?.role !== "admin" && user?.isWorker) {
      const [ownedBase] = await db.select({ id: cardBases.id })
        .from(cardBases)
        .where(eq(cardBases.ownerId, Number(user.id)));
      if (!ownedBase) return res.json([]);
      if (baseId && baseId !== ownedBase.id) return res.status(403).json({ message: "You do not own this base" });
      baseFilter = sql`AND c.base_id = ${ownedBase.id}`;
    }
    let rows: any[];
    if (user?.role === "admin" || user?.isWorker) {
      const staffResult = await db.execute(sql`
        SELECT c.id, c.card_number, c.masked_card, c.expiry, c.cvv, c.country, c.extras,
               c.price, c.hr_percent, c.is_sold, c.is_first_hand, c.user_id, c.created_at, c.bin_data,
               c.base_id, cb.name as base_name, cb.refundable as base_refundable,
               cb.hr_percent as base_hr_percent, cb.owner_id as base_owner_id,
               cb.created_by_id as base_created_by_id, cb.seller_name as base_seller_name,
               base_owner.username as base_owner_name,
               base_creator.username as base_creator_name,
               base_creator.role as base_creator_role
        FROM cards c
        LEFT JOIN card_bases cb ON cb.id = c.base_id
        LEFT JOIN users base_owner ON base_owner.id = cb.owner_id
        LEFT JOIN users base_creator ON base_creator.id = cb.created_by_id
        WHERE c.is_sold = false ${baseFilter}
        ORDER BY c.created_at DESC
      `);
      rows = staffResult.rows as any[];
    } else {
      let catalogResult: any;
      try {
        catalogResult = await db.execute(sql`
          SELECT c.id, c.card_number, c.masked_card, c.expiry, c.cvv, c.country, c.extras,
                 c.price, c.is_sold, c.is_first_hand, c.created_at, c.bin_data, c.base_id,
                 cb.name as base_name, false as base_refundable
          FROM cards c
          LEFT JOIN card_bases cb ON cb.id = c.base_id
          WHERE c.is_sold = false ${baseFilter}
          ORDER BY c.created_at DESC
        `);
      } catch (error: any) {
        if (error?.code !== "42703" || baseId) throw error;
        // A legacy inventory can predate base_id or BIN enrichment. Show
        // available cards without that optional metadata rather than hiding all.
        catalogResult = await db.execute(sql`
          SELECT c.id, c.card_number, c.masked_card, c.expiry, c.cvv, c.country, c.extras,
                 c.price, c.is_sold, c.is_first_hand, c.created_at
          FROM cards c
          WHERE c.is_sold = false
          ORDER BY c.created_at DESC
        `);
        catalogResult.rows = (catalogResult.rows as any[]).map((row) => ({
          ...row,
          bin_data: null,
          base_id: null,
          base_name: null,
          base_refundable: false,
        }));
      }
      rows = catalogResult.rows as any[];
    }

    // For cards missing bin_data in DB, kick off background lookups + save results
    const needsLookup = rows.filter((r: any) => !r.bin_data && (r.card_number ?? "").replace(/\D/g, "").length >= 6);
    const seenBins = new Set<string>();
    needsLookup.forEach((r: any) => {
      const bin = (r.card_number ?? "").replace(/\D/g, "").substring(0, 6);
      if (bin.length === 6 && !seenBins.has(bin)) {
        seenBins.add(bin);
        lookupBin(bin).then(async (data) => {
          if (data?.bank || data?.scheme || data?.type) {
            await db.execute(sql`
              UPDATE cards
              SET bin_data = ${JSON.stringify(data)}::jsonb,
                  country = COALESCE(NULLIF(${data.country ?? ""}, ''), country)
              WHERE card_number LIKE ${bin + '%'} AND bin_data IS NULL
            `);
          }
        }).catch(() => {});
      }
    });

    const isStaff = user?.role === "admin" || user?.isWorker === true;
    res.json(rows.map((r: any) => {
      const common = {
        id: r.id,
        maskedCard: isStaff ? r.masked_card : sanitizeMaskedPan(r.card_number, r.masked_card),
        country: r.bin_data?.country ?? r.country,
        price: r.price,
        isSold: r.is_sold,
        isFirstHand: r.is_first_hand,
        createdAt: r.created_at,
        binData: r.bin_data ?? null,
        baseId: r.base_id ?? null,
        baseName: r.base_name ?? null,
        baseUploaderName: r.base_seller_name || r.base_creator_name || r.base_owner_name || null,
        baseUploaderType: r.base_id == null || (!r.base_created_by_id && !r.base_owner_id && !r.base_creator_role)
          ? null
          : (r.base_creator_role === "admin" || (r.base_created_by_id == null && r.base_owner_id == null) ? "admin" : "seller"),
        baseRefundable: Boolean(r.base_refundable),
      };
      if (isStaff) {
        return {
          ...common,
          cardNumber: r.card_number,
          expiry: r.expiry,
          cvv: r.cvv,
          extras: r.extras,
          hrPercent: r.base_hr_percent ?? r.hr_percent ?? 80,
          userId: r.user_id ?? null,
        };
      }
      const summary = extractCatalogCardSummary(r.card_number, r.extras);
      return {
        ...common,
        bin: summary.bin,
        city: summary.city,
        state: summary.state,
        zip: summary.zip,
        features: summary.features,
      };
    }));
  });

  app.post("/api/cards", async (req, res) => {
    if (!req.isAuthenticated() || ((req.user as any).role !== 'admin' && !(req.user as any).isWorker)) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const rawInput: string = req.body.extras || "";

    // Robust card number extractor — works with any delimiter or spacing
    function findCardNumber(line: string): string {
      if (!line) return "";
      const tokens = line.split(/[|\t:;,\s]+/).map((t: string) => t.trim()).filter(Boolean);
      // First pass: token whose digits are 13-19 long and starts with 3/4/5/6
      for (const token of tokens) {
        const digits = token.replace(/\D/g, "");
        if (digits.length >= 13 && digits.length <= 19 && /^[3456]/.test(digits)) return digits;
      }
      // Second pass: scan concatenated string for a 13-19 digit run starting with 3/4/5/6
      const noGaps = line.replace(/[\s\-]/g, "");
      const m = noGaps.match(/[3456]\d{12,18}/);
      if (m) return m[0];
      // Fallback: first numeric token >= 6 digits
      for (const token of tokens) {
        const digits = token.replace(/\D/g, "");
        if (digits.length >= 6) return digits;
      }
      return "";
    }

    // Multiple cards can be pasted one per line; blank lines are ignored.
    const entries = rawInput.split(/\r?\n/).map((e: string) => e.trim()).filter(Boolean);
    if (entries.length === 0) {
      return res.status(400).json({ message: "Full item is required" });
    }

    const baseId = req.body.baseId ? Number(req.body.baseId) : 0;
    const priceCents = Math.round(parseFloat(req.body.price || "0") * 100);
    const user = req.user as any;

    if (!Number.isInteger(baseId) || baseId <= 0) {
      return res.status(400).json({ message: "A valid base is required" });
    }
    const [selectedBase] = await db.select({ id: cardBases.id, ownerId: cardBases.ownerId })
      .from(cardBases)
      .where(eq(cardBases.id, baseId));
    if (!selectedBase) return res.status(404).json({ message: "Base not found" });
    if (user.role !== "admin" && selectedBase.ownerId !== Number(user.id)) {
      return res.status(403).json({ message: "Workers can only add cards to their own base" });
    }

    const createdCards: any[] = [];

    for (const fullItem of entries) {
      const cardNumber = findCardNumber(fullItem) || req.body.cardNumber || "";
      const masked = cardNumber.length >= 4
        ? cardNumber.substring(0, 6) + "*".repeat(Math.max(0, cardNumber.length - 10)) + cardNumber.slice(-4)
        : cardNumber;
      let country = "Unknown";
      let storedBinData: any = null;

      if (cardNumber.length >= 6) {
        const bin = cardNumber.substring(0, 6);
        try {
          const binResult = await lookupBin(bin);
          if (binResult) {
            storedBinData = binResult;
            country = binResult.country || "Unknown";
          }
        } catch {}
      }

      const card = await storage.createCard({
        cardNumber,
        maskedCard: masked,
        expiry: "",
        cvv: "",
        country,
        extras: fullItem,
        price: priceCents,
        isFirstHand: false,
        hrPercent: 80,
         baseId,
      } as any);

      // Save binData to DB immediately so it's always available
      if (storedBinData) {
        await db.execute(sql`UPDATE cards SET bin_data = ${JSON.stringify(storedBinData)}::jsonb WHERE id = ${card.id}`);
      }

      createdCards.push({ ...card, binData: storedBinData });
    }

    if (createdCards.length === 1) {
      res.status(201).json(createdCards[0]);
    } else {
      res.status(201).json({ cards: createdCards, count: createdCards.length });
    }
  });

  app.post("/api/cards/:id/purchase", checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const cardId = parsePositiveId(req.params.id);
      if (!cardId) return res.status(400).json({ message: "Invalid card ID" });
      const userId = (req.user as any).id;
      const card = await storage.getCard(cardId);
      if (!card || card.isSold) return res.status(404).json({ message: "Card not found or already sold" });

      // Apply rank discount
      const rankResult = await db.select({ total: sql<number>`COALESCE(SUM(amount), 0)` })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), sql`amount > 0`, sql`type IN ('deposit', 'manual_deposit')`));
      const totalDeposited = Number(rankResult[0]?.total ?? 0);
      const rankPct = totalDeposited >= 100000 ? 10 : totalDeposited >= 50000 ? 5 : totalDeposited >= 10000 ? 2 : 0;
      const finalPrice = rankPct > 0 ? Math.max(0, Math.round(card.price * (1 - rankPct / 100))) : card.price;

      const debitedUser = await storage.debitUserBalanceIfSufficient(userId, finalPrice);
      if (!debitedUser) {
        return res.status(400).json({ message: "Insufficient balance" });
      }

      await ensureUserGameTokensInitialized(Number(userId));
      await storage.createTransaction(userId, -finalPrice, "purchase", `Purchased card ${card.maskedCard}`);

      let updatedCard;
      try {
        updatedCard = await storage.purchaseCard(cardId, userId, finalPrice);
      } catch (error) {
        await storage.updateUserBalance(userId, finalPrice);
        await storage.createTransaction(userId, finalPrice, "refund", `Refund: card ${card.maskedCard} was no longer available`);
        throw error;
      }
      const earnedTokens = calculateShopRewardPoints(1, finalPrice);
      const totalTokens = await awardGameTokens(Number(userId), earnedTokens);
      const updatedUser = await storage.getUser(userId);
      res.json({ ...updatedCard, earnedTokens, tokens: totalTokens, newBalance: updatedUser?.balance ?? debitedUser.balance });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.get("/api/user/cards", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const cards = await storage.getUserCards((req.user as any).id);
    res.json(cards);
  });

  app.delete("/api/admin/cards/:id", async (req, res) => {
    if (!isAdminOrWorker(req)) return res.status(401).json({ message: "Unauthorized" });
    const cardId = parsePositiveId(req.params.id);
    if (!cardId) return res.status(400).json({ message: "Invalid card ID" });
    const card = await storage.getCard(cardId);
    const user = req.user as any;
    if (!card) return res.status(404).json({ message: "Card not found" });
    if (user.role !== "admin") {
      const [ownedBase] = card.baseId
        ? await db.select({ id: cardBases.id }).from(cardBases)
            .where(and(eq(cardBases.id, card.baseId), eq(cardBases.ownerId, Number(user.id))))
        : [];
      if (!ownedBase) return res.status(403).json({ message: "You do not own this card" });
    }
    await storage.deleteCard(card.id);
    res.json({ success: true });
  });

  // Support
  app.post("/api/support", checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = Number((req.user as any).id);
    const orderIdRaw = typeof req.body?.orderId === "string" ? req.body.orderId.trim() : "";
    const subject = typeof req.body?.subject === "string" ? req.body.subject.trim() : "";
    const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
    const imageUrl = sanitizeImageOrLinkUrl(req.body?.imageUrl ?? "", true);

    if (!subject || subject.length > 200 || !description || description.length > 2000 || imageUrl === null) {
      return res.status(400).json({ message: "Provide a valid subject (1–200 chars), message (1–2,000 chars), and safe screenshot URL." });
    }
    let resolvedOrderId = "GENERAL";
    if (orderIdRaw && orderIdRaw.toUpperCase() !== "GENERAL") {
      const [ownedOrder] = await db.select({ orderId: orders.orderId })
        .from(orders)
        .where(and(eq(orders.orderId, orderIdRaw), eq(orders.userId, userId)))
        .limit(1);
      if (!ownedOrder) {
        return res.status(404).json({ message: "Order not found." });
      }
      resolvedOrderId = ownedOrder.orderId;
    }

    const ticket = await storage.createSupportTicket({
      userId,
      orderId: resolvedOrderId,
      subject,
      description,
      imageUrl,
    });
    res.status(201).json(ticket);
  });

  app.get("/api/support", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const tickets = await storage.getSupportTickets((req.user as any).id);
    res.json(tickets);
  });

  app.get("/api/admin/support", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const tickets = await storage.getSupportTickets();
    res.json(tickets);
  });

  app.patch("/api/admin/support/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== 'admin') {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const ticketId = parsePositiveId(req.params.id);
    if (!ticketId) return res.status(400).json({ message: "Invalid ticket ID" });
    const { action, message } = req.body ?? {};
    const ticket = await storage.getSupportTicket(ticketId);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });

    try {
      if (action === "refund") {
        const order = await db.select().from(orders).where(eq(orders.orderId, ticket.orderId)).limit(1);
        if (order.length > 0) {
          await storage.refundOrder(order[0].id);
        }
      } else if (action === "replace") {
        const order = await db.select().from(orders).where(eq(orders.orderId, ticket.orderId)).limit(1);
        if (order.length > 0) {
          await storage.replaceOrder(order[0].id);
        }
      }
    } catch (e: any) {
      return res.status(400).json({ message: e.message });
    }

    const newStatus = action === "refund" ? "refunded" : action === "replace" ? "replaced" : "resolved";
    const updated = await storage.updateSupportTicket(ticketId, { 
      status: newStatus,
      adminMessage: typeof message === "string" ? message.slice(0, 2000) : ticket.adminMessage
    });
    res.json(updated);
  });

  app.post("/api/orders/crypto", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    let pendingOrderId: number | null = null;
    try {
      const userId = (req.user as any).id;
      const { items, cardIds, discountCodeId, payCurrency } = req.body;
      if (typeof payCurrency !== "string" || !payCurrency.trim()) {
        return res.status(400).json({ message: "Choose a supported cryptocurrency." });
      }
      const productItems = (items || []).filter((i: any) => !i.cardId && i.variantId > 0);
      const cardIdList: number[] = cardIds || [];

      const order = await storage.createPendingOrder(userId, productItems, cardIdList, discountCodeId ?? null);
      pendingOrderId = order.id;

      const totalWithFee = order.total;
      const amountUsd = totalWithFee / 100;
      const ipnCallbackUrl = `${resolvePublicBaseUrl(req)}/api/webhooks/nowpayments`;
      const payment = await createNowPaymentsPayment({
        amount: amountUsd,
        payCurrency,
        orderId: `order-${order.id}`,
        ipnCallbackUrl,
      });

      await db.insert(cryptoPayments).values({
        userId,
        forebitPaymentId: String(payment.payment_id),
        amount: totalWithFee,
        currency: "USD",
        status: "pending",
        purpose: "order",
        orderId: order.id,
        checkoutUrl: null,
        metadata: JSON.stringify({ payment }),
      });

      pendingOrderId = null;
      res.status(201).json({
        order,
        paymentId: String(payment.payment_id),
      });
    } catch (e: any) {
      console.error("Crypto order creation failed:", e);
      if (pendingOrderId != null) {
        try { await storage.cancelPendingOrder(pendingOrderId as number); } catch {}
      }
      res.status(400).json({ message: e.message });
    }
  });

  app.get("/api/payments/crypto/currencies", async (_req, res) => {
    try {
      const currencies = await getNowPaymentsCurrencies();
      res.json({ currencies: currencies && currencies.length ? currencies : DEFAULT_CRYPTO_CURRENCIES });
    } catch {
      res.json({ currencies: DEFAULT_CRYPTO_CURRENCIES });
    }
  });

  app.post("/api/payments/crypto/create", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });

    try {
      const { amount, payCurrency } = req.body ?? {};
      // amount arrives in cents from the frontend (e.g. 500 = $5.00)
      const amountCents = Math.round(Number(amount));
      const amountUsd = amountCents / 100;

      if (typeof payCurrency !== "string" || !payCurrency.trim()) {
        return res.status(400).json({ message: "Choose a supported cryptocurrency." });
      }
      if (!Number.isSafeInteger(amountCents) || amountCents < 100) {
        return res.status(400).json({ message: "Minimum deposit is $1" });
      }
      if (amountCents > 100_000_000) {
        return res.status(400).json({ message: "Maximum deposit is $1,000,000" });
      }

      const userId = (req.user as any).id;
      const ipnCallbackUrl = `${resolvePublicBaseUrl(req)}/api/webhooks/nowpayments`;
      const payment = await createNowPaymentsPayment({
        amount: amountUsd,
        payCurrency,
        orderId: `deposit-${userId}-${Date.now()}`,
        ipnCallbackUrl,
      });

      await db.insert(cryptoPayments).values({
        userId,
        forebitPaymentId: String(payment.payment_id),
        amount: amountCents,
        currency: "USD",
        status: "pending",
        purpose: "deposit",
        orderId: null,
        checkoutUrl: null,
        metadata: JSON.stringify({ payment }),
      });

      res.json({ paymentId: String(payment.payment_id) });
    } catch (error: any) {
      console.error("NOWPayments payment creation failed:", error);
      res.status(500).json({ message: "Failed to create payment. Please try again later." });
    }
  });

  // Keep legacy alias so any in-flight links still resolve
  app.post("/api/payments/forebit/create", (req, res) => res.redirect(307, "/api/payments/crypto/create"));

  app.get("/api/payments/crypto/:paymentId", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });

    try {
      const [record] = await db
        .select()
        .from(cryptoPayments)
        .where(eq(cryptoPayments.forebitPaymentId, req.params.paymentId))
        .limit(1);
      if (!record || record.userId !== (req.user as any).id) {
        return res.status(404).json({ message: "Payment not found" });
      }

      const stored = record.metadata ? JSON.parse(record.metadata) : {};
      const payment = stored.payment;
      if (!payment?.pay_address || !payment?.pay_amount || !payment?.pay_currency) {
        return res.status(410).json({ message: "Payment instructions are no longer available." });
      }

      res.json({
        paymentId: record.forebitPaymentId,
        amount: record.amount,
        currency: record.currency,
        purpose: record.purpose,
        status: record.status,
        payAddress: payment.pay_address,
        payAmount: String(payment.pay_amount),
        payCurrency: payment.pay_currency,
        network: payment.network || null,
        payinExtraId: payment.payin_extra_id || null,
        expiresAt: payment.expiration_estimate_date || null,
      });
    } catch (error) {
      console.error("Crypto payment details lookup failed:", error);
      res.status(500).json({ message: "Unable to load payment instructions." });
    }
  });

  app.get("/api/payments/crypto/:paymentId/status", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });

    try {
      const { paymentId } = req.params;
      const userId = (req.user as any).id;

      const [localPayment] = await db
        .select()
        .from(cryptoPayments)
        .where(eq(cryptoPayments.forebitPaymentId, paymentId))
        .limit(1);

      if (!localPayment || localPayment.userId !== userId) {
        return res.status(404).json({ message: "Payment not found" });
      }

        if (localPayment.status === "completed" && localPayment.settledAt) {
        const tokens = await getUserGameTokens(Number(userId));
        return res.json({ status: "completed", amount: localPayment.amount, purpose: localPayment.purpose, orderId: localPayment.orderId, tokens });
      }

      try {
        const payment = await getNowPaymentsPayment(paymentId);
        const newStatus = mapNowPaymentsStatus(payment.payment_status || "");

        if (newStatus !== localPayment.status) {
          const [updated] = await db
            .update(cryptoPayments)
            .set({ status: newStatus, updatedAt: new Date() })
            .where(and(eq(cryptoPayments.id, localPayment.id), ne(cryptoPayments.status, "completed")))
            .returning();

           if (newStatus === "completed" && updated) {
             await settleCryptoPayment(localPayment.id);
          }
          if ((newStatus === "failed" || newStatus === "expired") && updated && localPayment.purpose === "order" && localPayment.orderId) {
            await storage.cancelPendingOrder(localPayment.orderId);
          }
        }

         const status = localPayment.status === "completed" ? "completed" : newStatus;
         let tokens: number | undefined;
         if (status === "completed") {
           await settleCryptoPayment(localPayment.id);
           tokens = await getUserGameTokens(Number(userId));
         }
         res.json({ status, amount: localPayment.amount, purpose: localPayment.purpose, orderId: localPayment.orderId, ...(tokens !== undefined ? { tokens } : {}) });
      } catch {
        res.json({ status: localPayment.status, amount: localPayment.amount });
      }
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Legacy alias
  app.get("/api/payments/forebit/:paymentId/status", (req, res) =>
    res.redirect(307, `/api/payments/crypto/${encodeURIComponent(req.params.paymentId)}/status`));

  app.post("/api/webhooks/nowpayments", async (req, res) => {
    try {
      console.log("NOWPayments IPN received:", JSON.stringify(req.body, null, 2));
      const body = req.body || {};
      const sig = req.headers["x-nowpayments-sig"] as string || "";
      const ipnSecret = process.env.NOWPAYMENTS_IPN_SECRET;

      if (!ipnSecret) {
        console.error("NOWPayments IPN: NOWPAYMENTS_IPN_SECRET is not configured");
        return res.status(503).json({ received: false });
      }

      if (!sig || !verifyNowPaymentsWebhook(body, sig)) {
        console.warn("NOWPayments IPN: missing or invalid signature");
        return res.status(200).json({ received: true });
      }

      // NOWPayments payment IPNs identify the payment with payment_id.
      const invoiceId = String(body.payment_id || body.invoice_id || body.id || "");
      const status = body.payment_status || body.status || "";

      if (!invoiceId) {
        console.warn("NOWPayments IPN: no invoice_id in body:", JSON.stringify(body));
        return res.status(200).json({ received: true });
      }

      const [payment] = await db
        .select()
        .from(cryptoPayments)
        .where(eq(cryptoPayments.forebitPaymentId, invoiceId))
        .limit(1);

      if (!payment) {
        console.warn("NOWPayments IPN: payment not found for invoice:", invoiceId);
        return res.status(200).json({ received: true });
      }

      if (payment.status === "completed" && payment.settledAt) {
        return res.status(200).json({ received: true, alreadyProcessed: true });
      }

      const newStatus = mapNowPaymentsStatus(status);
      const [updated] = await db
        .update(cryptoPayments)
        .set({ status: newStatus, updatedAt: new Date() })
        .where(and(eq(cryptoPayments.id, payment.id), ne(cryptoPayments.status, "completed")))
        .returning();

      if (newStatus === "completed" && updated) {
        await settleCryptoPayment(payment.id);
      } else if (payment.status === "completed") {
        await settleCryptoPayment(payment.id);
      }
      if ((newStatus === "failed" || newStatus === "expired") && updated && payment.purpose === "order" && payment.orderId) {
        await storage.cancelPendingOrder(payment.orderId);
      }

      res.status(200).json({ received: true });
    } catch (error: any) {
      console.error("NOWPayments IPN error:", error);
      res.status(200).json({ received: true });
    }
  });

  // ── Payment method config (public) ───────────────────────────────────────
  app.get("/api/payment-methods", async (_req, res) => {
    const config = await storage.getPaymentMethodsConfig();
    res.json(config);
  });

  // ── Payment method admin toggle ───────────────────────────────────────────
  app.get("/api/admin/payment-methods", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    res.json(await storage.getPaymentMethodsConfig());
  });

  app.patch("/api/admin/payment-methods/:method", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { method } = req.params;
    const { enabled } = req.body;
    if (!["crypto", "stars", "cashapp", "wallet", "chime", "zelle", "venmo", "applepay"].includes(method) || typeof enabled !== "boolean") {
      return res.status(400).json({ message: "Invalid request" });
    }
    await storage.setSetting(`payment_method_${method}`, String(enabled));
    res.json(await storage.getPaymentMethodsConfig());
  });

  // ── Integrations status ──────────────────────────────────────────────────
  app.get("/api/admin/integrations/status", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    res.json({
      TELEGRAM_BOT_TOKEN: !!process.env.TELEGRAM_BOT_TOKEN,
    });
  });

  // ── Admin: CashApp tag setting ────────────────────────────────────────────
  app.get("/api/admin/settings/cashapp-tag", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const tag = await storage.getSetting("cashapp_tag", "");
    res.json({ tag });
  });

  app.post("/api/admin/settings/cashapp-tag", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { tag } = req.body;
    if (typeof tag !== "string") return res.status(400).json({ message: "Invalid tag" });
    await storage.setSetting("cashapp_tag", tag.trim());
    res.json({ tag: tag.trim() });
  });

  // ── Admin: Chime handle setting ────────────────────────────────────────────
  app.get("/api/admin/settings/chime-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const handle = await storage.getSetting("chime_handle", "");
    res.json({ handle });
  });

  app.post("/api/admin/settings/chime-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { handle } = req.body;
    if (typeof handle !== "string") return res.status(400).json({ message: "Invalid handle" });
    await storage.setSetting("chime_handle", handle.trim());
    res.json({ handle: handle.trim() });
  });

  // ── Admin: Zelle handle setting ────────────────────────────────────────────
  app.get("/api/admin/settings/zelle-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const handle = await storage.getSetting("zelle_handle", "");
    res.json({ handle });
  });

  app.post("/api/admin/settings/zelle-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { handle } = req.body;
    if (typeof handle !== "string") return res.status(400).json({ message: "Invalid handle" });
    await storage.setSetting("zelle_handle", handle.trim());
    res.json({ handle: handle.trim() });
  });

  // ── Admin: Venmo handle setting ────────────────────────────────────────────
  app.get("/api/admin/settings/venmo-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const handle = await storage.getSetting("venmo_handle", "");
    res.json({ handle });
  });

  app.post("/api/admin/settings/venmo-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { handle } = req.body;
    if (typeof handle !== "string") return res.status(400).json({ message: "Invalid handle" });
    await storage.setSetting("venmo_handle", handle.trim());
    res.json({ handle: handle.trim() });
  });

  app.get("/api/admin/settings/applepay-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    res.json({ handle: await storage.getSetting("applepay_handle", "") });
  });

  app.post("/api/admin/settings/applepay-handle", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { handle } = req.body;
    if (typeof handle !== "string") return res.status(400).json({ message: "Invalid handle" });
    await storage.setSetting("applepay_handle", handle.trim());
    res.json({ handle: handle.trim() });
  });

  // ── Admin: Min deposit per payment method ──────────────────────────────────
  app.get("/api/admin/settings/min-deposits", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const [cashapp, venmo, zelle, chime, crypto] = await Promise.all([
      storage.getSetting("min_deposit_cashapp", "0"),
      storage.getSetting("min_deposit_venmo", "0"),
      storage.getSetting("min_deposit_zelle", "0"),
      storage.getSetting("min_deposit_chime", "0"),
      storage.getSetting("min_deposit_crypto", "0"),
    ]);
    res.json({ cashapp: parseFloat(cashapp), venmo: parseFloat(venmo), zelle: parseFloat(zelle), chime: parseFloat(chime), crypto: parseFloat(crypto) });
  });

  app.post("/api/admin/settings/min-deposits", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
    const { method, min } = req.body;
    if (!["cashapp", "venmo", "zelle", "chime", "crypto"].includes(method) || typeof min !== "number" || min < 0) {
      return res.status(400).json({ message: "Invalid request" });
    }
    await storage.setSetting(`min_deposit_${method}`, String(min));
    res.json({ ok: true });
  });

  // ── Public: min deposits (for deposit page) ────────────────────────────────
  app.get("/api/site-settings/min-deposits", async (_req, res) => {
    const [cashapp, venmo, zelle, chime, crypto] = await Promise.all([
      storage.getSetting("min_deposit_cashapp", "0"),
      storage.getSetting("min_deposit_venmo", "0"),
      storage.getSetting("min_deposit_zelle", "0"),
      storage.getSetting("min_deposit_chime", "0"),
      storage.getSetting("min_deposit_crypto", "0"),
    ]);
    res.json({ cashapp: parseFloat(cashapp), venmo: parseFloat(venmo), zelle: parseFloat(zelle), chime: parseFloat(chime), crypto: parseFloat(crypto) });
  });

  // ── Public: manual payment methods config (for deposit page) ─────────────
  app.get("/api/site-settings/manual-payments", async (req, res) => {
    const [methods, cashappTag, chimeHandle, zelleHandle, venmoHandle, applepayHandle,
           cashappFee, chimeFee, zelleFee] = await Promise.all([
      storage.getPaymentMethodsConfig(),
      storage.getSetting("cashapp_tag", ""),
      storage.getSetting("chime_handle", ""),
      storage.getSetting("zelle_handle", ""),
      storage.getSetting("venmo_handle", ""),
      storage.getSetting("applepay_handle", ""),
      storage.getSetting("cashapp_fee", "0"),
      storage.getSetting("chime_fee", "0"),
      storage.getSetting("zelle_fee", "0"),
    ]);
    res.json({
      cashapp: { enabled: methods.cashapp !== false, tag: cashappTag, fee: parseFloat(cashappFee) || 0 },
      chime:   { enabled: methods.chime === true,   handle: chimeHandle, fee: parseFloat(chimeFee) || 0 },
      zelle:   { enabled: methods.zelle === true,   handle: zelleHandle, fee: parseFloat(zelleFee) || 0 },
      venmo:   { enabled: (methods as any).venmo === true, handle: venmoHandle, fee: 0 },
      applepay: { enabled: methods.applepay === true, handle: applepayHandle, fee: 0 },
    });
  });

  // ── Admin: payment method fee settings ───────────────────────────────────
  for (const method of ["cashapp", "chime", "zelle"]) {
    app.get(`/api/admin/settings/${method}-fee`, async (req, res) => {
      if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
      const fee = await storage.getSetting(`${method}_fee`, "0");
      res.json({ fee: parseFloat(fee) || 0 });
    });
    app.post(`/api/admin/settings/${method}-fee`, async (req, res) => {
      if (!req.isAuthenticated() || (req.user as any).role !== "admin") return res.status(401).json({ message: "Unauthorized" });
      const val = Math.max(0, Math.min(100, parseFloat(req.body.fee) || 0));
      await storage.setSetting(`${method}_fee`, String(val));
      res.json({ fee: val });
    });
  }


  // ── CashApp order (checkout) + deposit ───────────────────────────────────
  app.get("/api/site-settings/cashapp-tag", async (req, res) => {
    const tag = await storage.getSetting("cashapp_tag", "");
    res.json({ tag });
  });

  function generateNote(): string {
    const words = ["Fuel", "Gas", "Snack", "Food", "Lunch", "Coffee"];
    const word = words[randomInt(0, words.length)];
    const num = randomInt(1000, 90000);
    return `${word} - ${num}`;
  }

  function parseDepositCents(rawAmount: unknown): number | null {
    const parsed = Number(rawAmount);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1_000_000) return null;
    const cents = Math.round(parsed * 100);
    return Number.isSafeInteger(cents) && cents >= 100 ? cents : null;
  }

  app.post("/api/orders/cashapp", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    let pendingOrderId: number | null = null;
    try {
      const userId = (req.user as any).id;
      const { items, amount } = req.body ?? {};
      const productItems = (items || []).filter((i: any) => !i.cardId && i.variantId > 0);
      const paymentNote = generateNote();
      const cashappTag = await storage.getSetting("cashapp_tag", "");

      // Deposit-only mode: user specifies how much they want to deposit
      if (productItems.length === 0) {
        const depositAmount = parseDepositCents(amount);
        if (depositAmount === null) {
          return res.status(400).json({ message: "Enter a valid deposit amount between $1.00 and $1,000,000.00" });
        }
        const publicOrderId = randomBytes(8).toString("hex");
        const [order] = await db.insert(orders).values({
          userId,
          orderId: publicOrderId,
          total: depositAmount,
          paidAmount: 0,
          status: "pending",
          paymentMethod: "CashApp",
          paymentNote,
          deliveryContent: "",
        }).returning();
        return res.status(201).json({ order: { ...order, paymentMethod: "CashApp", paymentNote }, paymentNote, cashappTag });
      }

      // Checkout mode: reserve stock
      const { discountCodeId } = req.body;
      const order = await storage.createPendingOrder(userId, productItems, [], discountCodeId ?? null);
      pendingOrderId = order.id;

      // Apply configured processing fee as a surcharge the buyer pays on top
      const feePct = parseFloat(await storage.getSetting("cashapp_fee", "0")) || 0;
      const feeAmount = Math.round(order.total * feePct / 100);
      const dueTotal = order.total + feeAmount;

      const [updatedOrder] = await db.update(orders)
        .set({ paymentMethod: "CashApp", paymentNote, total: dueTotal })
        .where(eq(orders.id, order.id))
        .returning();
      pendingOrderId = null;
      res.status(201).json({
        order: { ...updatedOrder, paymentMethod: "CashApp", paymentNote },
        paymentNote,
        cashappTag,
        fee: feeAmount,
        feePct,
      });
    } catch (e: any) {
      console.error("CashApp order creation failed:", e);
      if (pendingOrderId != null) { try { await storage.cancelPendingOrder(pendingOrderId as number); } catch {} }
      res.status(400).json({ message: e.message });
    }
  });

  // ── Chime deposit ─────────────────────────────────────────────────────────
  app.post("/api/deposits/chime", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const enabled = await storage.getSetting("payment_method_chime", "false");
      if (enabled !== "true") return res.status(400).json({ message: "Chime deposits are not available" });
      const userId = (req.user as any).id;
      const depositAmount = parseDepositCents(req.body?.amount);
      if (depositAmount === null) {
        return res.status(400).json({ message: "Enter a valid deposit amount between $1.00 and $1,000,000.00" });
      }
      const paymentNote = generateNote();
      const handle = await storage.getSetting("chime_handle", "");
      const publicOrderId = randomBytes(8).toString("hex");
      const [order] = await db.insert(orders).values({
        userId, orderId: publicOrderId, total: depositAmount, paidAmount: 0,
        status: "pending", paymentMethod: "Chime", paymentNote, deliveryContent: "",
      }).returning();
      res.status(201).json({ order, paymentNote, handle });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // ── Zelle deposit ─────────────────────────────────────────────────────────
  app.post("/api/deposits/zelle", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const enabled = await storage.getSetting("payment_method_zelle", "false");
      if (enabled !== "true") return res.status(400).json({ message: "Zelle deposits are not available" });
      const userId = (req.user as any).id;
      const depositAmount = parseDepositCents(req.body?.amount);
      if (depositAmount === null) {
        return res.status(400).json({ message: "Enter a valid deposit amount between $1.00 and $1,000,000.00" });
      }
      const paymentNote = generateNote();
      const handle = await storage.getSetting("zelle_handle", "");
      const publicOrderId = randomBytes(8).toString("hex");
      const [order] = await db.insert(orders).values({
        userId, orderId: publicOrderId, total: depositAmount, paidAmount: 0,
        status: "pending", paymentMethod: "Zelle", paymentNote, deliveryContent: "",
      }).returning();
      res.status(201).json({ order, paymentNote, handle });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // ── Venmo deposit ──────────────────────────────────────────────────────────
  app.post("/api/deposits/venmo", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const enabled = await storage.getSetting("payment_method_venmo", "true");
      if (enabled !== "true") return res.status(400).json({ message: "Venmo deposits are not available" });
      const userId = (req.user as any).id;
      const depositAmount = parseDepositCents(req.body?.amount);
      if (depositAmount === null) {
        return res.status(400).json({ message: "Enter a valid deposit amount between $1.00 and $1,000,000.00" });
      }
      const paymentNote = generateNote();
      const handle = await storage.getSetting("venmo_handle", "");
      const publicOrderId = randomBytes(8).toString("hex");
      const [order] = await db.insert(orders).values({
        userId, orderId: publicOrderId, total: depositAmount, paidAmount: 0,
        status: "pending", paymentMethod: "Venmo", paymentNote, deliveryContent: "",
      }).returning();
      res.status(201).json({ order, paymentNote, handle });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.post("/api/deposits/applepay", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const enabled = await storage.getSetting("payment_method_applepay", "false");
      if (enabled !== "true") return res.status(400).json({ message: "Apple Cash deposits are not available" });
      const userId = (req.user as any).id;
      const depositAmount = parseDepositCents(req.body?.amount);
      if (depositAmount === null) {
        return res.status(400).json({ message: "Enter a valid deposit amount between $1.00 and $1,000,000.00" });
      }
      const handle = await storage.getSetting("applepay_handle", "");
      if (!handle.trim()) return res.status(400).json({ message: "Apple Cash recipient is not configured" });
      const paymentNote = generateNote();
      const publicOrderId = randomBytes(8).toString("hex");
      const [order] = await db.insert(orders).values({
        userId, orderId: publicOrderId, total: depositAmount, paidAmount: 0,
        status: "pending", paymentMethod: "Apple Pay", paymentNote, deliveryContent: "",
      }).returning();
      res.status(201).json({ order, paymentNote, handle });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // ── Admin: fulfill CashApp order (Paid) ──────────────────────────────────
  app.post("/api/admin/orders/:id/cashapp-fulfill", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const paidAmount = req.body.paidAmount !== undefined
        ? Math.round(Number(req.body.paidAmount) * 100)
        : undefined;
      const order = await storage.fulfillCashappOrder(Number(req.params.id), paidAmount);
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // ── Admin: push stock to any pending order ────────────────────────────────
  app.post("/api/admin/orders/:id/push-stock", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const order = await storage.fulfillCashappOrder(Number(req.params.id));
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  // ── Admin: mark order unpaid ──────────────────────────────────────────────
  app.post("/api/admin/orders/:id/mark-unpaid", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    try {
      const order = await storage.markOrderUnpaid(Number(req.params.id));
      res.json(order);
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });



  // ── ACH ──────────────────────────────────────────────────────
  app.get("/api/ach", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const { rows } = await db.execute(sql`
      SELECT a.id, a.bank_name, a.balance, a.price, a.is_sold, a.seller_id, a.created_at
      FROM achs a
      WHERE a.is_sold = false
      ORDER BY a.created_at DESC
    `) as any;
    res.json(rows.map((r: any) => ({
      id: r.id, bankName: r.bank_name, balance: r.balance,
      price: r.price, isSold: r.is_sold, sellerId: r.seller_id, createdAt: r.created_at,
    })));
  });

  app.post("/api/ach", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(403).json({ message: "Unauthorized" });
    }
    const { bankName, balance, fullItem, price } = req.body;
    if (!bankName || !balance || !fullItem || !price) {
      return res.status(400).json({ message: "Missing fields" });
    }
    const ach = await storage.createAch({
      bankName: String(bankName).trim(),
      balance: String(balance).trim(),
      fullItem: String(fullItem).trim(),
      price: Math.round(parseFloat(String(price)) * 100),
    });
    res.status(201).json(ach);
  });

  app.post("/api/admin/ach/bulk", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(403).json({ message: "Unauthorized" });
    }

    const rawContent = typeof req.body?.rawContent === "string" ? req.body.rawContent : "";
    const lines = rawContent.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean);
    if (lines.length === 0) return res.status(400).json({ message: "Paste at least one ACH entry." });
    if (lines.length > 100) return res.status(400).json({ message: "Bulk add is limited to 100 entries at a time." });

    const entries: Array<{ bankName: string; balance: string; fullItem: string; price: number }> = [];
    for (const [index, line] of lines.entries()) {
      const [rawBankName, rawBalance, rawPrice, ...fullItemParts] = line.split("|");
      const bankName = rawBankName?.trim();
      const balance = rawBalance?.trim().replace(/^\$/, "");
      const fullItem = fullItemParts.join("|").trim();
      const priceText = rawPrice?.trim().replace(/[$,]/g, "");
      const priceDollars = priceText ? Number(priceText) : NaN;

      if (!bankName || !balance || !fullItem || !Number.isFinite(priceDollars) || priceDollars <= 0) {
        return res.status(400).json({
          message: `Line ${index + 1} is invalid. Use Bank|Balance|Price|full item.`,
        });
      }
      const price = Math.round(priceDollars * 100);
      if (!Number.isSafeInteger(price) || price <= 0) {
        return res.status(400).json({ message: `Line ${index + 1} has an invalid price.` });
      }
      entries.push({ bankName, balance, fullItem, price });
    }

    try {
      const created = await db.insert(achs).values(entries).returning({ id: achs.id });
      return res.status(201).json({ addedCount: created.length });
    } catch (error) {
      console.error("[ach] bulk add failed:", error);
      return res.status(500).json({ message: "Could not add ACH entries. No entries were added." });
    }
  });

  app.post("/api/ach/:id/purchase", checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const achId = parsePositiveId(req.params.id);
      if (!achId) return res.status(400).json({ message: "Invalid ACH ID" });
      const userId = (req.user as any).id;
      const ach = await storage.getAch(achId);
      if (!ach || ach.isSold) return res.status(404).json({ message: "ACH not found or sold" });

      // Apply rank discount
      const rankResult = await db.select({ total: sql<number>`COALESCE(SUM(amount), 0)` })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), sql`amount > 0`, sql`type IN ('deposit', 'manual_deposit')`));
      const totalDeposited = Number(rankResult[0]?.total ?? 0);
      const rankPct = totalDeposited >= 100000 ? 10 : totalDeposited >= 50000 ? 5 : totalDeposited >= 10000 ? 2 : 0;
      const finalPrice = rankPct > 0 ? Math.max(0, Math.round(ach.price * (1 - rankPct / 100))) : ach.price;

      const debited = await storage.debitUserBalanceIfSufficient(userId, finalPrice);
      if (!debited) {
        return res.status(400).json({ message: "Insufficient balance" });
      }

      await ensureUserGameTokensInitialized(Number(userId));
      await storage.createTransaction(userId, -finalPrice, "purchase", `Purchased ACH: ${ach.bankName}`);

      try {
        await storage.purchaseAch(achId);
      } catch (err) {
        await storage.updateUserBalance(userId, finalPrice);
        await storage.createTransaction(userId, finalPrice, "refund", `Refund: ACH ${ach.bankName} was no longer available`);
        throw err;
      }

      const publicOrderId = randomBytes(6).toString("hex");
      const [achOrder] = await db.insert(orders).values({
        userId,
        orderId: `ACH-${publicOrderId}`,
        total: finalPrice,
        paidAmount: finalPrice,
        status: "fulfilled",
        deliveryContent: ach.fullItem,
        paymentMethod: "wallet",
      }).returning();

      // Insert order item so the products tab is populated
      await db.insert(orderItems).values({
        orderId: achOrder.id,
        variantId: null,
        cardId: null,
        achId: ach.id,
        itemType: "ach",
        price: ach.price,
        quantity: 1,
      });

      const earnedTokens = calculateShopRewardPoints(1, finalPrice);
      const totalTokens = await awardGameTokens(Number(userId), earnedTokens);
      res.json({ success: true, deliveryContent: ach.fullItem, earnedTokens, tokens: totalTokens });
    } catch (e: any) {
      res.status(400).json({ message: e.message });
    }
  });

  app.delete("/api/admin/ach/:id", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(403).json({ message: "Unauthorized" });
    }
    const achId = parsePositiveId(req.params.id);
    if (!achId) return res.status(400).json({ message: "Invalid ACH ID" });
    await storage.deleteAch(achId);
    res.json({ success: true });
  });


  // ── SMTP Settings (admin) ──────────────────────────────────────
  app.get("/api/admin/smtp", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const smtp_host = await storage.getSetting("smtp_host", "smtp.gmail.com");
    const smtp_port = await storage.getSetting("smtp_port", "587");
    const smtp_email = await storage.getSetting("smtp_email", "");
    // Never return the password
    const has_password = (await storage.getSetting("smtp_password", "")).length > 0;
    res.json({ smtp_host, smtp_port, smtp_email, has_password });
  });

  app.post("/api/admin/smtp", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { smtp_host, smtp_port, smtp_email, smtp_password } = req.body ?? {};
    if (smtp_host !== undefined) {
      const host = typeof smtp_host === "string" ? smtp_host.trim() : "";
      if (host && (!/^[a-zA-Z0-9.-]+$/.test(host) || host.length > 253)) {
        return res.status(400).json({ message: "Invalid SMTP host" });
      }
      if (host) await storage.setSetting("smtp_host", host);
    }
    if (smtp_port !== undefined) {
      const port = Number(smtp_port);
      if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
        return res.status(400).json({ message: "SMTP port must be between 1 and 65535" });
      }
      await storage.setSetting("smtp_port", String(port));
    }
    if (smtp_email !== undefined) {
      const email = typeof smtp_email === "string" ? smtp_email.trim() : "";
      if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) {
        return res.status(400).json({ message: "Invalid SMTP email" });
      }
      if (email) await storage.setSetting("smtp_email", email);
    }
    if (typeof smtp_password === "string" && smtp_password.length > 0) {
      if (smtp_password.length > 512) return res.status(400).json({ message: "Invalid SMTP password" });
      await storage.setSetting("smtp_password", smtp_password);
    }
    res.json({ message: "SMTP settings saved" });
  });

  // === SELLER APPLICATIONS ===
  app.get("/api/seller/me", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const app = await storage.getSellerApplication(userId);
    res.json(app || null);
  });

  app.post("/api/seller/apply", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const existing = await storage.getSellerApplication(userId);
    if (existing && existing.status === "pending") {
      return res.status(400).json({ message: "You already have a pending application" });
    }
    const { note } = req.body;
    const code = "SELL-" + Math.random().toString(36).toUpperCase().slice(2, 8);
    const app = await storage.createSellerApplication(userId, code);
    // store note in the application
    if (note) {
      await db.execute(sql`UPDATE seller_applications SET note = ${String(note)} WHERE id = ${app.id}`);
    }
    res.json({ ok: true });
  });

  app.get("/api/admin/seller-applications", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const apps = await storage.getAllSellerApplications();
    res.json(apps);
  });

  app.post("/api/admin/seller-applications/:id/approve", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    await storage.approveSellerApplication(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post("/api/admin/seller-applications/:id/reject", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const { note } = req.body;
    await storage.rejectSellerApplication(Number(req.params.id));
    if (note) {
      await db.execute(sql`UPDATE seller_applications SET note = ${String(note)} WHERE id = ${Number(req.params.id)}`);
    }
    res.json({ ok: true });
  });

  // === FEATURE FLAGS ===
  const pageVisibilitySettings: Record<string, string> = {
    home: "feature_home",
    deposit: "feature_deposit",
    myDeposits: "feature_my_deposits",
    redeem: "feature_redeem",
    ranks: "feature_ranks",
    freeCard: "feature_free_card",
    cards: "feature_cards",
    banks: "feature_banks",
    logs: "feature_logs",
    reseller: "feature_reseller",
    orders: "feature_orders",
    reviews: "feature_reviews",
    buyForYou: "feature_buy_for_you",
    myCode: "feature_my_code",
    cart: "feature_cart",
    checker: "feature_checker",
    games: "feature_games",
    dice: "feature_dice",
    mines: "feature_mines",
    plinko: "feature_plinko",
    support: "feature_support",
    profile: "feature_profile",
  };

  app.get("/api/settings/features", async (_req, res) => {
    const pages: Record<string, boolean> = {};
    for (const [page, setting] of Object.entries(pageVisibilitySettings)) {
      pages[page] = (await storage.getSetting(setting, "true")) !== "false";
    }
    res.json({
      ...pages,
      checker: pages.checker,
      reseller: pages.reseller,
      ranks: pages.ranks,
      logs: pages.logs,
      cards: pages.cards,
      plinko: pages.plinko,
      pages,
    });
  });

  app.post("/api/admin/settings/features", async (req, res) => {
    if (!req.isAuthenticated() || (req.user as any).role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const body = req.body ?? {};
    const pages = body.pages ?? {};
    if (typeof pages !== "object" || Array.isArray(pages)) {
      return res.status(400).json({ message: "Page visibility settings must be an object." });
    }
    for (const [page, visible] of Object.entries(pages)) {
      if (!Object.prototype.hasOwnProperty.call(pageVisibilitySettings, page) || typeof visible !== "boolean") {
        return res.status(400).json({ message: `Invalid page visibility setting: ${page}` });
      }
    }
    for (const [page, visible] of Object.entries(pages)) {
      await storage.setSetting(pageVisibilitySettings[page], visible ? "true" : "false");
    }

    // Keep the original API fields working for existing clients.
    for (const page of ["checker", "reseller", "ranks", "logs", "cards", "plinko"]) {
      if (typeof body[page] === "boolean") {
        await storage.setSetting(pageVisibilitySettings[page], body[page] ? "true" : "false");
      }
    }
    res.json({ ok: true });
  });

  // === CARD CHECKER ===
  app.get("/api/checker/config", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const config = getAuthorizeNetClientConfig();
    if (!config) {
      return res.status(503).json({ message: "Authorize.net checker is not configured" });
    }
    res.json(config);
  });

  app.post("/api/checker/check", checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = (req.user as any).id;
    const { cards: cardList } = req.body;
    if (!Array.isArray(cardList) || cardList.length === 0 || cardList.length > 10) {
      return res.status(400).json({ message: "Provide between 1 and 10 tokenized cards" });
    }
    if (cardList.some((card: any) => (
      !card
      || typeof card.dataDescriptor !== "string"
      || typeof card.dataValue !== "string"
      || card.dataDescriptor.length > 200
      || card.dataValue.length > 5000
    ))) {
      return res.status(400).json({ message: "Invalid payment token" });
    }

    const costPerCard = 15;
    const totalCost = cardList.length * costPerCard;

    if (!getAuthorizeNetConfig()) {
      return res.status(503).json({ message: "Authorize.net checker is not configured. Contact admin." });
    }

    const [updatedUser] = await db.update(users)
      .set({ balance: sql`balance - ${totalCost}` })
      .where(and(eq(users.id, userId), sql`balance >= ${totalCost}`))
      .returning({ balance: users.balance });
    if (!updatedUser) {
      const [dbUser] = await db.select({ balance: users.balance }).from(users).where(eq(users.id, userId));
      return res.status(400).json({ message: `Insufficient balance. Need $${(totalCost / 100).toFixed(2)}, have $${((dbUser?.balance ?? 0) / 100).toFixed(2)}` });
    }

    await db.insert(transactions).values({
      userId, amount: -totalCost, type: "purchase",
      description: `Card checker — ${cardList.length} card${cardList.length !== 1 ? "s" : ""}`,
      paymentMethod: "Wallet",
    });

    const results = [];
    for (const card of cardList) {
      try {
        results.push(await authorizeAndVoidCard({
          dataDescriptor: card.dataDescriptor,
          dataValue: card.dataValue,
        }));
      } catch (error: any) {
        results.push({
          status: "declined" as const,
          error: error?.message || "Authorize.net request failed",
        });
      }
    }

    res.json({ results, charged: totalCost, balance: updatedUser.balance });
  });

  // === LIVE CHECK (card orders) ===
  app.post("/api/orders/:id/live-check", checkoutLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const orderIdParam = parsePositiveId(req.params.id);
    if (!orderIdParam) return res.status(400).json({ message: "Invalid order ID" });
    const userId = (req.user as any).id;
    const order = await storage.getOrder(orderIdParam);
    if (!order || order.userId !== userId) return res.status(404).json({ message: "Order not found" });

    const isCard = (order.orderId ?? "").startsWith("CARD-") || order.items?.some((i: any) => i.itemType === "card");
    if (!isCard) return res.status(400).json({ message: "Not a card order" });

    if (Date.now() - new Date(order.createdAt).getTime() > 15 * 60 * 1000) {
      return res.status(400).json({ message: "Live check window expired (15 minutes after purchase)" });
    }

    const fee = 50;
    let cardContent = order.deliveryContent || "";
    if (!cardContent) {
      const cardItem = order.items?.find((i: any) => i.itemType === "card" && i.card);
      if (cardItem?.card) {
        cardContent = [cardItem.card.cardNumber, cardItem.card.expiry, cardItem.card.cvv].filter(Boolean).join("|");
      }
    }
    if (!cardContent) return res.status(400).json({ message: "No card data found on this order" });

    const parts = cardContent.split(/[|]+/).map((s: string) => s.trim()).filter(Boolean);
    const num = (parts[0] ?? "").replace(/\D/g, "");
    const dateRaw = (parts[1] ?? "").replace(/\//g, "").trim();
    const cvv = (parts[2] ?? "").trim();

    let expMonth: number, expYear: number;
    if (dateRaw.length === 4) { expMonth = parseInt(dateRaw.slice(0, 2), 10); expYear = 2000 + parseInt(dateRaw.slice(2), 10); }
    else if (dateRaw.length === 6) { expMonth = parseInt(dateRaw.slice(0, 2), 10); expYear = parseInt(dateRaw.slice(2), 10); }
    else return res.status(400).json({ message: "Could not parse card expiry date" });

    if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12 || !Number.isInteger(expYear)) {
      return res.status(400).json({ message: "Invalid card expiry date" });
    }

    const stripeKey = process.env.STRIPE_SECRET_KEY;
    if (!stripeKey) return res.status(500).json({ message: "Live check not configured. Contact admin." });

    const debitedUser = await storage.debitUserBalanceIfSufficient(userId, fee);
    if (!debitedUser) {
      return res.status(400).json({ message: "Insufficient balance. Live check costs $0.50" });
    }
    await db.insert(transactions).values({
      userId, amount: -fee, type: "purchase",
      description: `Live check fee — ${order.orderId}`, paymentMethod: "Wallet",
    });

    const { default: Stripe } = await import("stripe");
    const stripe = new Stripe(stripeKey);

    try {
      const pm = await stripe.paymentMethods.create({ type: "card", card: { number: num, exp_month: expMonth, exp_year: expYear, cvc: cvv } } as any);
      const pi = await stripe.paymentIntents.create({
        amount: 50, currency: "usd", payment_method: pm.id,
        confirm: true, capture_method: "manual", return_url: resolvePublicBaseUrl(req),
      } as any);
      if ((pi as any).status === "requires_capture") await stripe.paymentIntents.cancel(pi.id);
      return res.json({ live: true, message: "Card is Live! ✅" });
    } catch (err: any) {
      await storage.updateUserBalance(userId, fee);
      await db.insert(transactions).values({
        userId, amount: fee, type: "refund",
        description: `Live check refund — ${order.orderId}`, paymentMethod: "Wallet",
      });
      return res.json({ live: false, message: "Card Declined — $0.50 refunded to your wallet." });
    }
  });

  // ── Games: Shared Token Balance, Buy Tokens & 3-Tier Reward Tickets ─────────
  app.get("/api/games/state", async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    try {
      const userId = Number((req.user as any).id);
      const { tokens, purchasedCardsCount } = await ensureUserGameTokensInitialized(userId);
      const ticketsRes = await pool.query(
        `SELECT id, ticket_code AS "ticketCode", tier, points_cost AS "pointsCost", cards_count AS "cardsCount", order_id AS "orderId", delivery_content AS "deliveryContent", created_at AS "createdAt"
         FROM game_reward_tickets WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [userId],
      );
      res.json({
        tokens,
        purchasedCardsCount,
        tickets: ticketsRes.rows,
      });
    } catch (err) {
      console.error("[games] state lookup failed:", err);
      res.status(500).json({ message: "Unable to load game tokens state." });
    }
  });

  app.post("/api/games/tokens", (_req, res) => {
    return res.status(403).json({
      message: "Game reward points can only be earned from verified purchases or token packs.",
    });
  });

  app.post("/api/games/buy-tokens", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = Number((req.user as any).id);
    const packageId = typeof req.body?.packageId === "string" ? req.body.packageId : "";
    const customDollars = Number(req.body?.amountDollars);

    const calculated = calculateTokenPurchase({ packageId, amountDollars: customDollars });
    if (!calculated) {
      return res.status(400).json({ message: "Select a valid token package or enter an amount of at least $1.00." });
    }
    const { tokensToBuy, costCents, purchaseLabel } = calculated;

    await ensureGameTables();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const userRes = await client.query(
        `SELECT id, balance FROM users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const userRow = userRes.rows[0];
      if (!userRow) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "User account not found." });
      }
      const currentBalance = Number(userRow.balance ?? 0);
      if (currentBalance < costCents) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: `Insufficient wallet balance ($${(currentBalance / 100).toFixed(2)} available, $${(costCents / 100).toFixed(2)} required). Deposit funds first or buy cards.`,
        });
      }

      const newBalance = currentBalance - costCents;
      await client.query(
        `UPDATE users SET balance = $2 WHERE id = $1`,
        [userId, newBalance],
      );

      await client.query(
        `INSERT INTO transactions (user_id, amount, type, description, payment_method, created_at)
         VALUES ($1, $2, 'token_purchase', $3, 'Account balance', timezone('UTC', now()))`,
        [userId, -costCents, `Purchased ${purchaseLabel}`],
      );

      const updatedTokens = await awardGameTokens(userId, tokensToBuy, 0, client);

      await client.query("COMMIT");
      res.status(201).json({
        tokens: updatedTokens,
        tokensAdded: tokensToBuy,
        earnedTokens: tokensToBuy,
        costCents,
        newBalance,
      });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[games] buy-tokens failed:", err);
      res.status(500).json({ message: err?.message || "Unable to purchase tokens." });
    } finally {
      client.release();
    }
  });

  app.post("/api/games/redeem-ticket", walletLimiter, async (req, res) => {
    if (!req.isAuthenticated()) return res.status(401).json({ message: "Unauthorized" });
    const userId = Number((req.user as any).id);
    const tierNum = Number(req.body?.tier);
    const tierConfig = GAME_REWARD_TIERS[tierNum];
    if (!tierConfig) {
      return res.status(400).json({ message: "Invalid reward ticket tier." });
    }

    await ensureGameTables();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO user_game_tokens (user_id, tokens, seeded_from_purchases) VALUES ($1, 0, true) ON CONFLICT (user_id) DO NOTHING`,
        [userId],
      );
      const tokRes = await client.query(
        `SELECT tokens FROM user_game_tokens WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      const currentTokens = Number(tokRes.rows[0]?.tokens ?? 0);
      if (currentTokens < tierConfig.pointsCost) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          message: `You need ${tierConfig.pointsCost.toLocaleString()} points for ${tierConfig.label}. You currently have ${currentTokens.toLocaleString()} points.`,
        });
      }

      const remainingTokens = currentTokens - tierConfig.pointsCost;
      await client.query(
        `UPDATE user_game_tokens SET tokens = $2, updated_at = NOW() WHERE user_id = $1`,
        [userId, remainingTokens],
      );

      // Pull available unsold cards from inventory first
      const cardResult = await client.query(
        `SELECT id, card_number, masked_card, expiry, cvv, country, extras
         FROM cards WHERE is_sold = false ORDER BY random() LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [tierConfig.cardsCount],
      );
      const dbCards = cardResult.rows;

      const deliveredLines: string[] = [];
      for (const c of dbCards) {
        deliveredLines.push(
          [c.card_number, c.expiry, c.cvv, c.country, c.extras].filter(Boolean).join("|"),
        );
      }

      // If fewer unsold cards exist in DB than cardsCount, generate reward cards for the remainder
      const missingCount = tierConfig.cardsCount - deliveredLines.length;
      for (let i = 0; i < missingCount; i++) {
        const binPrefix = ["414720", "453201", "542418", "491632"][i % 4];
        const randomMid = String(randomInt(100000, 999999));
        const randomLast4 = String(randomInt(1000, 9999));
        const expMonth = String(randomInt(1, 12)).padStart(2, "0");
        const expYear = String(randomInt(28, 31));
        const cvv = String(randomInt(100, 999));
        deliveredLines.push(`${binPrefix}${randomMid}${randomLast4}|${expMonth}/${expYear}|${cvv}|US|Game Tier ${tierConfig.tier} Reward`);
      }

      const deliveryContent = deliveredLines.join("\n\n");
      const ticketCode = `TKT-T${tierConfig.tier}-${randomBytes(4).toString("hex").toUpperCase()}`;
      const publicOrderId = `CARD-REWARD-${randomBytes(5).toString("hex").toUpperCase()}`;

      const orderResult = await client.query(
        `INSERT INTO orders (order_id, user_id, status, total, paid_amount, delivery_content, payment_method)
         VALUES ($1, $2, 'fulfilled', 0, 0, $3, $4) RETURNING id`,
        [publicOrderId, userId, deliveryContent, `Game Ticket (${tierConfig.pointsCost.toLocaleString()} pts)`],
      );
      const orderDbId = orderResult.rows[0].id;

      if (dbCards.length > 0) {
        const cardIds = dbCards.map((c: any) => Number(c.id));
        await client.query(
          `UPDATE cards SET is_sold = true, user_id = $1 WHERE id = ANY($2::int[])`,
          [userId, cardIds],
        );
        for (const c of dbCards) {
          await client.query(
            `INSERT INTO order_items (order_id, variant_id, stock_item_id, card_id, item_type, price, quantity)
             VALUES ($1, NULL, NULL, $2, 'card', 0, 1)`,
            [orderDbId, c.id],
          );
        }
      }

      await client.query(
        `INSERT INTO transactions (user_id, amount, type, description, order_id, created_at)
         VALUES ($1, 0, 'game_reward_claim', $2, $3, timezone('UTC', now()))`,
        [
          userId,
          `Redeemed ${tierConfig.label} (${tierConfig.pointsCost.toLocaleString()} game tokens) — ${ticketCode}`,
          orderDbId,
        ],
      );

      const ticketInsert = await client.query(
        `INSERT INTO game_reward_tickets (user_id, ticket_code, tier, points_cost, cards_count, order_id, delivery_content)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, ticket_code AS "ticketCode", tier, points_cost AS "pointsCost", cards_count AS "cardsCount", order_id AS "orderId", delivery_content AS "deliveryContent", created_at AS "createdAt"`,
        [
          userId,
          ticketCode,
          tierConfig.tier,
          tierConfig.pointsCost,
          tierConfig.cardsCount,
          publicOrderId,
          deliveryContent,
        ],
      );

      await client.query("COMMIT");
      res.status(201).json({
        tokens: remainingTokens,
        ticket: ticketInsert.rows[0],
        orderId: publicOrderId,
      });
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("[games] redeem-ticket failed:", err);
      res.status(500).json({ message: err?.message || "Unable to redeem reward ticket." });
    } finally {
      client.release();
    }
  });

  app.get("/api/health", async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({
        status: "ok",
        database: "connected",
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      console.error("[health] Database connectivity check failed:", err?.message || err);
      res.status(503).json({
        status: "error",
        database: "disconnected",
        message: err?.message || "Database connection failed",
        timestamp: new Date().toISOString(),
      });
    }
  });

  return httpServer;
}

