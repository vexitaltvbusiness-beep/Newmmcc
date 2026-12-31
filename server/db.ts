import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "../shared/schema.js";
import fs from "fs";
import path from "path";

const { Pool } = pg;

const configuredDatabaseUrl =
  process.env.DATABASE_TRANSACTION_POOLER_URL ||
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL_NON_POOLING ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL;

function useSupabaseTransactionPooler(connectionString: string): string {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    return connectionString;
  }
  const isSupabaseSessionPooler =
    parsed.hostname.endsWith(".pooler.supabase.com") && parsed.port === "5432";

  if (isSupabaseSessionPooler) {
    parsed.port = "6543";
    console.info("[db] Supabase transaction pooler enabled");
  }

  return parsed.toString();
}

const databaseUrl = configuredDatabaseUrl
  ? useSupabaseTransactionPooler(configuredDatabaseUrl)
  : undefined;

export function assertDatabaseConfigured() {
  if (databaseUrl || process.env.PGHOST) {
    return;
  }
  if (process.env.VERCEL) {
    throw new Error(
      "DATABASE_URL (or POSTGRES_URL) must be configured in Vercel Project Settings -> Environment Variables.",
    );
  }
  console.info("[db] Running with embedded PGlite storage (zero-configuration local database)");
}

const usesSupabaseHost = Boolean(databaseUrl && /(?:supabase\.co|pooler\.supabase\.com)/i.test(databaseUrl));

let pool: any;
let db: any;

if (databaseUrl || process.env.PGHOST) {
  pool = new Pool({
    connectionString: databaseUrl,
    ...(usesSupabaseHost ? { ssl: { rejectUnauthorized: false } } : {}),
    max: process.env.VERCEL ? 3 : 10,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 10_000,
  });
  db = drizzlePg(pool, { schema });
} else if (process.env.NODE_ENV === "test") {
  // Lightweight no-op pool/db stub for unit tests that import modules referencing db/pool
  pool = {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => ({
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {},
    }),
    end: async () => {},
    on: () => {},
    totalCount: 0,
    idleCount: 0,
    waitingCount: 0,
  };
  db = {};
} else {
  let dbPath = "";
  let pglite: any = null;
  let currentDb: any;

  const removeDirQuietly = (targetPath: string) => {
    try {
      if (targetPath && fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { recursive: true, force: true });
      }
    } catch {
      // Ignore cleanup errors
    }
  };

  const cleanupStaleFallbackDirs = (dataDir: string, keepPath: string) => {
    try {
      for (const entry of fs.readdirSync(dataDir)) {
        if (entry.startsWith("nexus_pg_")) {
          const full = path.join(dataDir, entry);
          if (full !== keepPath) {
            removeDirQuietly(full);
          }
        }
      }
    } catch {
      // Ignore directory listing errors
    }
  };

  const initDatabaseInstance = async () => {
    const [{ PGlite }, { drizzle: drizzlePglite }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("drizzle-orm/pglite"),
    ]);

    const dataDir = path.resolve(process.cwd(), ".data");
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    dbPath = path.join(dataDir, "nexus_pg");
    cleanupStaleFallbackDirs(dataDir, dbPath);

    // If a snapshot/cleanup removed files inside nexus_pg leaving an incomplete directory,
    // wipe it before PGlite attempts to open it so startup succeeds cleanly on the first try.
    if (fs.existsSync(dbPath)) {
      const pgVersionFile = path.join(dbPath, "PG_VERSION");
      const pgControlFile = path.join(dbPath, "global", "pg_control");
      if (!fs.existsSync(pgVersionFile) || !fs.existsSync(pgControlFile)) {
        console.warn("[db] Incomplete PGlite data directory detected; recreating cleanly");
        removeDirQuietly(dbPath);
      } else {
        const stalePidFile = path.join(dbPath, "postmaster.pid");
        if (fs.existsSync(stalePidFile)) {
          removeDirQuietly(stalePidFile);
        }
      }
    }

    try {
      pglite = new PGlite(dbPath);
      await pglite.waitReady;
    } catch (err: any) {
      console.warn("[db] PGlite disk initialization/startup failed, recreating clean storage:", err?.message || err);
      removeDirQuietly(dbPath);

      try {
        pglite = new PGlite(dbPath);
        await pglite.waitReady;
      } catch (innerErr: any) {
        console.warn("[db] Fresh disk path fallback failed, using pure in-memory PGlite instance:", innerErr?.message || innerErr);
        dbPath = "";
        pglite = new PGlite();
        await pglite.waitReady;
      }
    }
    return drizzlePglite;
  };

  const migrationFiles = [
    "supabase/migrations/20260831213000_initial_marketplace_schema.sql",
    "supabase/migrations/20260901000000_telegram_referral_credits.sql",
    "supabase/migrations/20260916090000_card_base_refundability.sql",
    "supabase/migrations/20260916100000_card_base_ownership.sql",
    "supabase/migrations/20260916110000_card_base_valid_rate.sql",
    "supabase/migrations/20261015080000_card_base_creator.sql",
    "migrations/20261015_card_base_seller_name.sql",
  ];

  const applyMigrationsAndVerify = async (instance: any, forceMigrations = false) => {
    const markerPath = dbPath ? path.join(dbPath, ".migrations_v2_applied") : "";
    if (forceMigrations || !markerPath || !fs.existsSync(markerPath)) {
      for (const relPath of migrationFiles) {
        const fullPath = path.resolve(process.cwd(), relPath);
        if (fs.existsSync(fullPath)) {
          const sqlContent = fs.readFileSync(fullPath, "utf-8");
          await instance.exec(sqlContent);
        }
      }
      await instance.exec(`
        ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at timestamp;
        CREATE TABLE IF NOT EXISTS "session" (
          "sid" varchar NOT NULL PRIMARY KEY,
          "sess" json NOT NULL,
          "expire" timestamp(6) NOT NULL
        );
        CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");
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
        ALTER TABLE transactions ADD COLUMN IF NOT EXISTS vouch_id INTEGER;
        ALTER TABLE transactions ADD COLUMN IF NOT EXISTS order_id INTEGER;
        CREATE TABLE IF NOT EXISTS vouch_tokens (
          id SERIAL PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          order_id INTEGER NOT NULL REFERENCES orders(id),
          user_id INTEGER NOT NULL REFERENCES users(id),
          telegram_chat_id TEXT,
          telegram_user_id TEXT,
          telegram_username TEXT,
          expires_at TIMESTAMP NOT NULL,
          used_at TIMESTAMP,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
        CREATE TABLE IF NOT EXISTS vouches (
          id SERIAL PRIMARY KEY,
          order_id INTEGER NOT NULL REFERENCES orders(id),
          user_id INTEGER NOT NULL REFERENCES users(id),
          telegram_chat_id TEXT NOT NULL,
          telegram_user_id TEXT NOT NULL,
          telegram_username TEXT,
          telegram_file_id TEXT NOT NULL,
          image_hash TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'pending',
          reward_amount INTEGER NOT NULL DEFAULT 50,
          credit_transaction_id INTEGER REFERENCES transactions(id),
          admin_chat_id TEXT,
          admin_message_id INTEGER,
          reviewed_by TEXT,
          rejection_reason TEXT,
          balance_before INTEGER,
          balance_after INTEGER,
          created_at TIMESTAMP NOT NULL DEFAULT NOW(),
          reviewed_at TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS vouch_tokens_order_idx ON vouch_tokens(order_id);
        CREATE INDEX IF NOT EXISTS vouch_tokens_chat_idx ON vouch_tokens(telegram_chat_id);
        CREATE INDEX IF NOT EXISTS vouches_order_idx ON vouches(order_id);
        CREATE INDEX IF NOT EXISTS vouches_chat_idx ON vouches(telegram_chat_id);
        CREATE UNIQUE INDEX IF NOT EXISTS vouches_credit_transaction_idx
          ON vouches(credit_transaction_id) WHERE credit_transaction_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS transactions_vouch_unique_idx
          ON transactions(vouch_id) WHERE vouch_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS vouches_one_approved_order_idx
          ON vouches(order_id) WHERE status = 'approved';
        CREATE TABLE IF NOT EXISTS user_game_tokens (
          user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          tokens integer NOT NULL DEFAULT 0,
          seeded_from_purchases boolean NOT NULL DEFAULT false,
          updated_at timestamptz NOT NULL DEFAULT NOW()
        );
        ALTER TABLE user_game_tokens ADD COLUMN IF NOT EXISTS seeded_from_purchases boolean NOT NULL DEFAULT false;
        CREATE TABLE IF NOT EXISTS game_reward_tickets (
          id serial PRIMARY KEY,
          user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          ticket_code varchar(64) NOT NULL,
          tier integer NOT NULL,
          points_cost integer NOT NULL,
          cards_count integer NOT NULL,
          order_id varchar(64) NOT NULL,
          delivery_content text NOT NULL DEFAULT '',
          created_at timestamptz NOT NULL DEFAULT NOW()
        );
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
          completed_at TIMESTAMP,
          charged_amount INTEGER,
          CONSTRAINT buy_for_you_requests_category_check CHECK (category IN ('food','weed','facebook'))
        );
        CREATE TABLE IF NOT EXISTS buy_for_you_messages (
          id SERIAL PRIMARY KEY,
          request_id INTEGER NOT NULL REFERENCES buy_for_you_requests(id),
          sender_role TEXT NOT NULL CHECK (sender_role IN ('user','admin')),
          message TEXT NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        );
      `);
      if (markerPath) {
        try {
          fs.writeFileSync(markerPath, new Date().toISOString(), "utf-8");
        } catch {
          // Ignore write error
        }
      }
    }

    // Verify core and Telegram drop relations can be opened without OID corruption
    await instance.exec(`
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
      SELECT COUNT(*)::int FROM telegram_license_drops;
    `);
  };

  const recreateDatabase = async () => {
    console.warn("[db] Corrupted PGlite relation/catalog or WASM abort detected, recreating database...");
    try {
      if (typeof pglite !== "undefined" && pglite && typeof pglite.close === "function") {
        await pglite.close().catch(() => {});
      }
    } catch {
      // Ignore close error
    }
    const drizzlePglite = await initDatabaseInstance();
    if (pglite) {
      currentDb = drizzlePglite(pglite, { schema });
      await applyMigrationsAndVerify(pglite, true);
    }
  };

  const initPromise = (async () => {
    try {
      const drizzlePglite = await initDatabaseInstance();
      currentDb = drizzlePglite(pglite, { schema });
      await applyMigrationsAndVerify(pglite, false);
      console.info("[db] Embedded PGlite migrations initialized successfully");
    } catch (err) {
      console.warn("[db] PGlite startup verification failed, attempting recovery:", err instanceof Error ? err.message : err);
      try {
        await recreateDatabase();
        console.info("[db] Embedded PGlite recovered and initialized successfully");
      } catch (fatalErr) {
        console.error("[db] Error initializing PGlite schema after recovery:", fatalErr);
      }
    }
  })();

  db = new Proxy({} as any, {
    get(_target, prop) {
      if (!currentDb) {
        // Return a dummy or proxy function if accessed before initPromise resolves
        return (..._args: any[]) => {
          throw new Error("Database is still initializing. Please wait a moment.");
        };
      }
      const value = (currentDb as any)[prop];
      return typeof value === "function" ? value.bind(currentDb) : value;
    },
  });

  let queryQueue: Promise<any> = Promise.resolve();
  const enqueueQuery = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queryQueue.then(fn, fn);
    queryQueue = next.catch(() => {});
    return next;
  };

  // Create compatible pool interface for connect-pg-simple and raw queries
  pool = {
    query: async (queryTextOrConfig: any, valuesOrCb?: any, maybeCb?: any) => {
      await initPromise;
      let text = typeof queryTextOrConfig === "string" ? queryTextOrConfig : queryTextOrConfig.text;
      let values = Array.isArray(valuesOrCb)
        ? valuesOrCb
        : typeof queryTextOrConfig === "object" && Array.isArray(queryTextOrConfig.values)
        ? queryTextOrConfig.values
        : [];
      let cb = typeof valuesOrCb === "function" ? valuesOrCb : maybeCb;

      const executeOnce = async () => {
        const trimmed = String(text ?? "").trim().replace(/;+\s*$/, "");
        const isMultiStatement = values.length === 0 && trimmed.includes(";");
        return isMultiStatement
          ? ((await pglite.exec(text))?.at(-1) ?? { rows: [], rowCount: 0 })
          : await pglite.query(text, values);
      };

      try {
        const res = await enqueueQuery(async () => {
          try {
            return await executeOnce();
          } catch (err: any) {
            if (/could not open relation with OID/i.test(String(err?.message ?? ""))) {
              await recreateDatabase();
              return await executeOnce();
            }
            throw err;
          }
        });
        if (cb) cb(null, res);
        return res;
      } catch (err) {
        if (cb) {
          cb(err);
          return null;
        }
        throw err;
      }
    },
    connect: async () => {
      await initPromise;
      return {
        query: async (queryText: string, params?: any[]) => {
          return enqueueQuery(() => pglite.query(queryText, params));
        },
        release: () => {},
      };
    },
    end: async () => {
      await pglite?.close?.();
    },
    on: () => {},
    totalCount: 1,
    idleCount: 1,
    waitingCount: 0,
  };
}

export { pool, db };
