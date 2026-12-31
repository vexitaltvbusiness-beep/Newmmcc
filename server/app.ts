import express, { type Request, Response, NextFunction } from "express";
import helmet from "helmet";
import { registerRoutes } from "./routes.js";
import { createServer, type Server } from "http";
import { storage } from "./storage.js";
import { assertDatabaseConfigured, pool, db } from "./db.js";
import { sql } from "drizzle-orm";
import { pollPendingCryptoPayments } from "./crypto-poller.js";
import { startTelegramBot } from "./telegram.js";
import { log } from "./logger.js";
import { ensureVouchSchema } from "./vouches.js";
import { ensureTelegramReferralSchema } from "./telegram-referrals.js";
import { ADMIN_EMAILS } from "./auth.js";

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

export interface AppInitializationOptions {
  startBackgroundJobs?: boolean;
}

export function createApp() {
  const app = express();
  const httpServer = createServer(app);

  app.disable("x-powered-by");
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    frameguard: false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
  }));
  app.use((_req, res, next) => {
    res.setHeader("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
    next();
  });

  app.use(
    express.json({
      limit: "6mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: "6mb" }));

  function removeSensitiveFields(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(removeSensitiveFields);
    if (!value || typeof value !== "object") return value;

    // Only sanitize plain objects. Non-plain objects such as Date (and other
    // class instances) must be returned untouched, otherwise destructuring them
    // below would collapse them into an empty `{}` and break JSON output.
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;

    const hidden = new Set(["password", "loginCode", "smtp_password", "smtpPassword"]);
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !hidden.has(key))
        .map(([key, nested]) => [key, removeSensitiveFields(nested)]),
    );
  }

  // Password hashes, legacy login codes, and stored mail credentials must never
  // be returned accidentally by an API handler.
  app.use((_req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => originalJson(removeSensitiveFields(body))) as typeof res.json;
    next();
  });

  app.use((req, res, next) => {
    const start = Date.now();
    const path = req.path;

    res.on("finish", () => {
      const duration = Date.now() - start;
      if (path.startsWith("/api")) {
        log(`${req.method} ${path} ${res.statusCode} in ${duration}ms`);
      }
    });

    next();
  });

  return { app, httpServer };
}

export async function initializeApp(
  app: express.Express,
  httpServer: Server,
  options: AppInitializationOptions = {},
) {
  const { startBackgroundJobs = true } = options;

  assertDatabaseConfigured();

  // Ensure core tables exist in a single batched query for fast startup.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS "session" (
      "sid" varchar NOT NULL,
      "sess" json NOT NULL,
      "expire" timestamp(6) NOT NULL,
      CONSTRAINT "session_pkey" PRIMARY KEY ("sid") NOT DEFERRABLE INITIALLY IMMEDIATE
    );
    CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
    ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp;
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      token_hash varchar(64) PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW(),
      consumed_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx
      ON password_reset_tokens (user_id, expires_at);
    ALTER TABLE "crypto_payments" ADD COLUMN IF NOT EXISTS "settled_at" timestamp;
  `);
  await Promise.all([
    ensureVouchSchema(),
    ensureTelegramReferralSchema(),
  ]);
  if (ADMIN_EMAILS.size > 0) {
    await pool.query(
      `UPDATE users SET role = 'admin' WHERE LOWER(email) = ANY($1::text[]) AND role <> 'admin'`,
      [Array.from(ADMIN_EMAILS)],
    );
  }
  await registerRoutes(httpServer, app);

  app.use("/api", (_req, res) => {
    return res.status(404).json({ message: "API route not found" });
  });

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = status >= 500 && process.env.NODE_ENV === "production"
      ? "Internal Server Error"
      : err.message || "Internal Server Error";

    console.error("Internal Server Error:", err instanceof Error ? err.message : err);

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // Ensure default empty site settings exist (awaited so short-lived serverless
  // invocations never drop in-flight queries when freezing).
  try {
    await db.execute(sql`
      INSERT INTO site_settings (key, value) VALUES
        ('cashapp_tag',            ''),
        ('payment_method_cashapp', 'false'),
        ('payment_method_chime',   'false'),
        ('payment_method_zelle',   'false'),
        ('payment_method_applepay', 'false'),
        ('payment_method_crypto',  'true')
      ON CONFLICT (key) DO NOTHING
    `);
    log("Site settings initialization complete");
  } catch (e) {
    console.error("Site settings initialization failed:", e);
  }

  // Vercel functions are short-lived and may scale horizontally, so long-running
  // cleanup, payment polling, and Telegram polling stay disabled there.
  if (!startBackgroundJobs) return;

  const cancelStaleOrders = async () => {
    try {
      const cancelled = await storage.cancelStalePendingOrders(60 * 60 * 1000);
      if (cancelled > 0) {
        log(`Cancelled ${cancelled} stale pending order(s) older than 1 hour`);
      }
    } catch (err) {
      console.error("Error in stale order cleanup job:", err);
    }
  };
  cancelStaleOrders();
  setInterval(cancelStaleOrders, 5 * 60 * 1000);

  const expireStaleCrypto = async () => {
    try {
      const expired = await storage.expireStaleCryptoPayments(2 * 60 * 60 * 1000);
      if (expired > 0) {
        log(`Expired ${expired} stale crypto payment(s) older than 2 hours`);
      }
    } catch (err) {
      console.error("Error in crypto expiry job:", err);
    }
  };
  expireStaleCrypto();
  setInterval(expireStaleCrypto, 5 * 60 * 1000);

  pollPendingCryptoPayments();
  setInterval(pollPendingCryptoPayments, 30 * 1000);

  // Telegram permits only one long-polling consumer per bot token. Keep the
  // preview process from competing with the published production bot.
  if (process.env.NODE_ENV === "production") {
    startTelegramBot();
  } else {
    log("Telegram polling disabled in development; use the published bot", "telegram");
  }
}