import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { Express, Request, Response, NextFunction } from "express";
import session from "express-session";
import rateLimit from "express-rate-limit";
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { storage } from "./storage.js";
import { User, userIps, users } from "../shared/schema.js";
import pgSession from "connect-pg-simple";
import { pool, db } from "./db.js";
import { eq } from "drizzle-orm";
import nodemailer from "nodemailer";

const scryptAsync = promisify(scrypt);

let activeSessionSecret = process.env.SESSION_SECRET || "";
if (!activeSessionSecret) {
  activeSessionSecret = randomBytes(32).toString("hex");
}

function credentialDigest(passwordHash?: string | null): string {
  return createHash("sha256")
    .update(passwordHash || "")
    .digest("hex")
    .slice(0, 16);
}

export function createAuthToken(
  userId: number,
  rememberMe = false,
  passwordHash?: string | null,
): string {
  const ttlMs = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  const exp = Date.now() + ttlMs;
  const pwTag = credentialDigest(passwordHash);
  const payload = `${userId}.${exp}.${pwTag}`;
  const sig = createHmac("sha256", activeSessionSecret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifyAuthToken(
  token: string,
): { userId: number; pwTag: string } | null {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [idStr, expStr, pwTag, sig] = parts;
  if (!/^[a-f0-9]{16}$/i.test(pwTag) || !/^[a-f0-9]{64}$/i.test(sig)) {
    return null;
  }
  const userId = Number.parseInt(idStr, 10);
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isFinite(exp) || Date.now() > exp) {
    return null;
  }
  const payload = `${idStr}.${expStr}.${pwTag}`;
  const expectedSig = createHmac("sha256", activeSessionSecret).update(payload).digest("hex");
  const sigBuf = Buffer.from(sig, "hex");
  const expectedBuf = Buffer.from(expectedSig, "hex");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  return { userId, pwTag };
}

export function authTokenMatchesUser(
  parsed: { userId: number; pwTag: string },
  user: { id: number; password?: string | null; isBanned?: boolean | null },
): boolean {
  if (!user || user.isBanned || user.id !== parsed.userId) return false;
  const expectedTag = credentialDigest(user.password);
  const a = Buffer.from(parsed.pwTag, "hex");
  const b = Buffer.from(expectedTag, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function revokeUserSessions(userId: number, exceptSessionId?: string): Promise<void> {
  try {
    if (exceptSessionId) {
      await pool.query(
        `DELETE FROM "session" WHERE (sess::jsonb -> 'passport' ->> 'user') = $1 AND sid <> $2`,
        [String(userId), exceptSessionId],
      );
      return;
    }
    await pool.query(
      `DELETE FROM "session" WHERE (sess::jsonb -> 'passport' ->> 'user') = $1`,
      [String(userId)],
    );
  } catch {
    // Fallback if session table is unavailable in unit tests
  }
}

export function isValidHttpHost(hostHeader?: string | null): boolean {
  if (!hostHeader) return false;
  return /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(hostHeader.trim());
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

export async function comparePassword(supplied: string, stored: string) {
  if (!stored || !stored.includes(".")) return false;
  const [hashed, salt] = stored.split(".");
  const hashedBuf = Buffer.from(hashed, "hex");
  const suppliedBuf = (await scryptAsync(supplied, salt, 64)) as Buffer;
  if (hashedBuf.length !== suppliedBuf.length) return false;
  return timingSafeEqual(hashedBuf, suppliedBuf);
}

export const MIN_PASSWORD_LENGTH = 8;

const DEFAULT_ADMIN_EMAILS = ["noitactv@gmail.com"];

export const ADMIN_EMAILS = new Set([
  ...DEFAULT_ADMIN_EMAILS,
  ...(process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
]);

export function isConfiguredAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return ADMIN_EMAILS.has(email.trim().toLowerCase());
}

export function toPublicUser<T extends Record<string, unknown>>(user: T) {
  const { password, loginCode, ...publicUser } = user;
  return publicUser;
}

function generateAnonUsername(): string {
  return "anon-" + randomBytes(4).toString("hex");
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { message: "Too many login attempts. Try again in 15 minutes." },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: { message: "Too many accounts created from this IP. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { message: "Too many password reset requests. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

export const passwordChangeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { message: "Too many password change attempts. Try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

function requireSameOrigin(req: Request, res: Response, next: NextFunction) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method) || !req.isAuthenticated()) {
    return next();
  }

  // Requests explicitly authenticated with a non-ambient header token cannot be forged via HTML forms.
  if ((req as any)._authenticatedViaToken === true) {
    return next();
  }

  const origin = req.get("origin");
  const referer = req.get("referer");
  const source = origin || referer;
  if (!source) {
    console.warn("[auth] missing origin on cookie-authenticated mutation", { path: req.path, method: req.method });
    return res.status(403).json({ message: "Invalid request origin" });
  }

  const allowedHosts = new Set<string>();
  const host = req.get("host");
  if (host) allowedHosts.add(host.toLowerCase());
  for (const h of (req.get("x-forwarded-host") || "").split(",")) {
    if (h.trim()) allowedHosts.add(h.trim().toLowerCase());
  }
  try {
    if (process.env.PUBLIC_APP_URL) allowedHosts.add(new URL(process.env.PUBLIC_APP_URL).host.toLowerCase());
    if (process.env.APP_URL) allowedHosts.add(new URL(process.env.APP_URL).host.toLowerCase());
  } catch {}
  if (process.env.VERCEL_URL) allowedHosts.add(process.env.VERCEL_URL.trim().toLowerCase());
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    allowedHosts.add(process.env.VERCEL_PROJECT_PRODUCTION_URL.trim().toLowerCase());
  }

  try {
    const sourceHost = new URL(source).host.toLowerCase();
    if (!allowedHosts.has(sourceHost)) {
      console.warn("[auth] origin rejected", { source, allowed: Array.from(allowedHosts) });
      return res.status(403).json({ message: "Invalid request origin" });
    }
  } catch {
    return res.status(403).json({ message: "Invalid request origin" });
  }

  next();
}

function establishSession(
  req: Request,
  user: User,
  _next: NextFunction,
  res: Response,
  status: number,
  rememberMe = false,
) {
  const token = createAuthToken(user.id, rememberMe, user.password);
  res.setHeader("X-Auth-Token", token);
  const publicUser = {
    ...toPublicUser(user as unknown as Record<string, unknown>),
    authToken: token,
  };

  req.session.regenerate((sessionError) => {
    if (sessionError) {
      console.warn("[auth] session regenerate fallback:", sessionError);
      return res.status(status).json(publicUser);
    }
    const isHttps = req.secure || req.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
    req.session.cookie.maxAge = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
    if (isHttps) {
      req.session.cookie.secure = true;
      req.session.cookie.sameSite = "none";
      (req.session.cookie as any).partitioned = true;
    }
    req.login(user, (loginError) => {
      if (loginError) {
        console.warn("[auth] req.login fallback:", loginError);
        return res.status(status).json(publicUser);
      }
      req.session.save((saveError) => {
        if (saveError) {
          console.warn("[auth] session save fallback:", saveError);
        }
        res.status(status).json(publicUser);
      });
    });
  });
}

export function setupAuth(app: Express) {
  const PGStore = pgSession(session);

  if (!process.env.SESSION_SECRET) {
    console.warn("[SECURITY] SESSION_SECRET is not configured; using an ephemeral secret.");
  }

  const sessionSettings: session.SessionOptions = {
    name: "uc_session",
    secret: activeSessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    proxy: true,
    store: new PGStore({ pool, createTableIfMissing: true }),
    cookie: {
      secure: "auto",
      httpOnly: true,
      sameSite: "lax",
      maxAge: 1000 * 60 * 60 * 24,
    }
  };

  // Reverse proxies rewrite TLS headers; trust the single proxy hop.
  app.set("trust proxy", 1);

  app.use(session(sessionSettings));
  app.use(passport.initialize());
  app.use(passport.session());

  // Fallback token authentication for cross-origin iframe contexts where browsers block 3P cookies
  app.use(async (req, _res, next) => {
    if (req.isAuthenticated && req.isAuthenticated() && req.user) {
      return next();
    }
    const rawToken =
      req.get("x-auth-token") ||
      (req.get("authorization")?.startsWith("Bearer ")
        ? req.get("authorization")!.slice(7).trim()
        : "");
    if (!rawToken) return next();
    const parsed = verifyAuthToken(rawToken);
    if (!parsed) return next();
    try {
      const user = await storage.getUser(parsed.userId);
      if (user && authTokenMatchesUser(parsed, user)) {
        if (isConfiguredAdminEmail(user.email) && user.role !== "admin") {
          user.role = "admin";
          await db.update(users).set({ role: "admin" }).where(eq(users.id, user.id)).catch(() => {});
        }
        req.user = user;
        (req as any)._authenticatedViaToken = true;
        (req as any).isAuthenticated = () => true;
      }
    } catch (err) {
      console.warn("[auth] token user lookup failed:", err);
    }
    next();
  });

  app.use(requireSameOrigin);

  passport.serializeUser((user, done) => done(null, (user as User).id));
  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await storage.getUser(id);
      if (!user || user.isBanned) return done(null, false);
      if (isConfiguredAdminEmail(user.email) && user.role !== "admin") {
        user.role = "admin";
        await db.update(users).set({ role: "admin" }).where(eq(users.id, user.id)).catch(() => {});
      }
      done(null, user);
    } catch (err) {
      done(err);
    }
  });

  // Login — email + password
  app.post("/api/login", loginLimiter, async (req, res, next) => {
    try {
      const { email, password, rememberMe } = req.body ?? {};
      if (
        !email ||
        typeof email !== "string" ||
        email.length > 254 ||
        !password ||
        typeof password !== "string" ||
        password.length > 512
      ) {
        return res.status(400).json({ message: "Email and password required" });
      }

      const normalEmail = email.trim().toLowerCase();
      const [user] = await db.select().from(users).where(eq(users.email, normalEmail));
      if (!user || !user.password || !(await comparePassword(password, user.password))) {
        return res.status(401).json({ message: "Invalid email or password" });
      }
      if (user.isBanned) {
        return res.status(403).json({ message: "Your account has been banned" });
      }

      if (isConfiguredAdminEmail(user.email) && user.role !== "admin") {
        user.role = "admin";
        await db.update(users).set({ role: "admin" }).where(eq(users.id, user.id)).catch(() => {});
      }

      const clientIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || "";
      if (clientIp) {
        await db.insert(userIps).values({ userId: user.id, ip: clientIp }).catch(() => {});
      }

      establishSession(req, user, next, res, 200, Boolean(rememberMe));
    } catch (err) {
      next(err);
    }
  });


  // Register — email + password, auto-generate username
  app.post("/api/register", registerLimiter, async (req, res, next) => {
    try {
      const { email, password, agreedToTerms } = req.body ?? {};
      if (
        !email ||
        typeof email !== "string" ||
        email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
      ) {
        return res.status(400).json({ message: "Valid email required" });
      }
      if (agreedToTerms !== true) {
        return res.status(400).json({ message: "You must accept the Terms of Service and Privacy Policy" });
      }
      if (
        !password ||
        typeof password !== "string" ||
        password.length < MIN_PASSWORD_LENGTH ||
        password.length > 512
      ) {
        return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
      }

      const normalEmail = email.trim().toLowerCase();

      // Check if email already taken. The response remains generic to avoid
      // allowing attackers to enumerate registered accounts.
      const [existing] = await db.select().from(users).where(eq(users.email, normalEmail));
      if (existing) return res.status(400).json({ message: "Unable to create account with these details" });

      const username = generateAnonUsername();
      const hashed = await hashPassword(password);

      const user = await storage.createUser({
        username,
        email: normalEmail,
        password: hashed,
        loginCode: "",
        telegramUsername: "",
        role: isConfiguredAdminEmail(normalEmail) ? "admin" : "user",
        termsAcceptedAt: new Date(),
      } as any);

      establishSession(req, user, next, res, 201);
    } catch (err: any) {
      if (err.code === "23505") {
        return res.status(400).json({ message: "Unable to create account with these details" });
      }
      next(err);
    }
  });

  // Password recovery uses one-time, hashed tokens. The configured SMTP sender
  // is used only to deliver reset links; credentials never leave the server.
  app.post("/api/password/forgot", passwordResetLimiter, async (req, res) => {
    const { email } = req.body ?? {};
    if (
      typeof email !== "string" ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }

    try {
      const host = await storage.getSetting("smtp_host", "");
      const port = Number(await storage.getSetting("smtp_port", "587"));
      const sender = await storage.getSetting("smtp_email", "");
      const password = await storage.getSetting("smtp_password", "");
      if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !sender || !password) {
        return res.status(503).json({ message: "Password reset email is not available right now. Please try again later." });
      }

      const user = await storage.getUserByEmail(email.trim().toLowerCase());
      if (user?.password) {
        const rawToken = randomBytes(32).toString("hex");
        const tokenHash = createHash("sha256").update(rawToken).digest("hex");
        await pool.query(
          `DELETE FROM password_reset_tokens
           WHERE user_id = $1 OR expires_at <= NOW() OR consumed_at IS NOT NULL`,
          [user.id],
        );
        await pool.query(
          `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
           VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`,
          [user.id, tokenHash],
        );

        const configuredBaseUrl = (process.env.PUBLIC_APP_URL ?? process.env.APP_URL)?.trim();
        const vercelFallbackHost = (
          process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL
        )?.trim();
        let resetOrigin: string;
        if (configuredBaseUrl) {
          const configuredUrl = new URL(configuredBaseUrl);
          if (!["https:", ...(process.env.NODE_ENV === "production" ? [] : ["http:"])].includes(configuredUrl.protocol)) {
            throw new Error("PUBLIC_APP_URL must use HTTPS");
          }
          resetOrigin = configuredUrl.origin;
        } else if (process.env.VERCEL && isValidHttpHost(vercelFallbackHost)) {
          resetOrigin = `https://${vercelFallbackHost}`;
        } else if (process.env.NODE_ENV === "production") {
          throw new Error("PUBLIC_APP_URL must be configured in production for password recovery");
        } else {
          const hostHeader = req.get("host");
          if (!isValidHttpHost(hostHeader)) throw new Error("Unable to determine password reset host");
          resetOrigin = new URL(`${req.protocol}://${hostHeader}`).origin;
        }
        const resetUrl = new URL(`/reset-password?token=${rawToken}`, resetOrigin).toString();
        const transporter = nodemailer.createTransport({
          host,
          port,
          secure: port === 465,
          auth: { user: sender, pass: password },
        });

        try {
          await transporter.sendMail({
            from: `"FoxyCards" <${sender}>`,
            to: user.email,
            subject: "Reset your FoxyCards password",
            text: `We received a request to reset your password. Use this link within 30 minutes:\n\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
            html: `<p>We received a request to reset your FoxyCards password.</p><p><a href="${resetUrl}">Reset your password</a></p><p>This link expires in 30 minutes. If you did not request this, you can ignore this email.</p>`,
          });
        } catch (mailError) {
          await pool.query("DELETE FROM password_reset_tokens WHERE token_hash = $1", [tokenHash]);
          throw mailError;
        }
      }

      // Do not reveal whether the email address has an account.
      return res.json({ message: "If an account exists for that email, a reset link has been sent." });
    } catch (error) {
      console.error("[auth] password reset request failed:", error instanceof Error ? error.message : error);
      return res.status(503).json({ message: "Password reset email is not available right now. Please try again later." });
    }
  });

  app.post("/api/password/reset", passwordResetLimiter, async (req, res) => {
    const { token, password } = req.body ?? {};
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ message: "This reset link is invalid or has expired." });
    }
    if (
      typeof password !== "string" ||
      password.length < MIN_PASSWORD_LENGTH ||
      password.length > 512
    ) {
      return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    const tokenHash = createHash("sha256").update(token).digest("hex");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = (await client.query(
        `SELECT user_id
         FROM password_reset_tokens
         WHERE token_hash = $1 AND expires_at > NOW() AND consumed_at IS NULL
         FOR UPDATE`,
        [tokenHash],
      )) as { rows: { user_id: number }[] };
      const reset = found.rows[0];
      if (!reset) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "This reset link is invalid or has expired." });
      }

      const hashedPassword = await hashPassword(password);
      await client.query("UPDATE users SET password = $1 WHERE id = $2", [hashedPassword, reset.user_id]);
      await client.query(
        `UPDATE password_reset_tokens
         SET consumed_at = NOW()
         WHERE user_id = $1 AND consumed_at IS NULL`,
        [reset.user_id],
      );
      await client.query("COMMIT");
      await revokeUserSessions(reset.user_id);
      return res.json({ message: "Password updated successfully." });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error("[auth] password reset failed:", error instanceof Error ? error.message : error);
      return res.status(500).json({ message: "Unable to update your password right now." });
    } finally {
      client.release();
    }
  });

  app.post("/api/logout", (req, res, next) => {
    const isHttps = req.secure || req.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
    req.logout((err) => {
      if (err) return next(err);
      req.session.destroy((destroyError) => {
        if (destroyError) return next(destroyError);
        res.clearCookie("uc_session", {
          httpOnly: true,
          sameSite: isHttps ? "none" : "lax",
          secure: isHttps,
          path: "/",
        });
        res.sendStatus(200);
      });
    });
  });

  app.get("/api/user", (req, res) => {
    if (!req.isAuthenticated() || !req.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    return res.json(toPublicUser(req.user as unknown as Record<string, unknown>));
  });
}
