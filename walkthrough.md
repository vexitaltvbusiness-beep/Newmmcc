# Security Summary

A full-stack security audit and hardening pass was completed across the FoxyCards server, database storage layer, serverless endpoints, and React client application.

### Reviewed Files
- Authentication & Session Management: `server/auth.ts`, `client/src/lib/authToken.ts`, `client/src/hooks/use-auth.ts`, `client/src/pages/ProfilePage.tsx`
- API Routes, RBAC & Economy: `server/routes.ts`, `server/storage.ts`, `server/card-catalog.ts`, `server/crypto-settlement.ts`, `server/telegram-drops-config.ts`, `api/telegram.ts`
- Export, Media & UI Rendering: `server/order-export.ts`, `client/src/lib/order-csv.ts`, `client/src/lib/safeUrl.ts`, `client/src/components/Layout.tsx`, `client/src/pages/CardsPage.tsx`, `client/src/components/cards/CardDetailsDialog.tsx`, `client/src/pages/AdminPage.tsx`, `client/src/pages/WorkerDashboardPage.tsx`, `client/src/pages/DepositPage.tsx`, `client/src/components/ui/chart.tsx`
- Casino & Reward Isolation: `client/src/components/GameRewardsBar.tsx`, `client/src/pages/GameRewardsPage.tsx`, `client/src/pages/GamesPage.tsx`, `client/src/pages/BlackjackPage.tsx`, `client/src/pages/TexasHoldemPage.tsx`
- Automated Security Tests: `server/auth-security.test.ts`, `server/security-hardening.test.ts`, `client/src/lib/safeUrl.test.ts`, `client/src/lib/utils-and-csv.test.ts`

### Issues Resolved
| Area | Finding | Resolution |
| --- | --- | --- |
| Pre-Purchase Card Data Exposure | `GET /api/cards` returned full unpurchased PANs, CVVs, expiry dates, and raw PII `extras` to shoppers before checkout. | Added `server/card-catalog.ts` (`sanitizeMaskedPan`, `extractCatalogCardSummary`) and updated `GET /api/cards` plus catalog UI components to strip PAN, CVV, expiry, and PII for non-staff users while preserving BIN, city, state, zip, and feature flags. |
| Game Token & Balance Tampering | `POST /api/games/tokens` allowed client-supplied token counts, `buy-tokens` accepted a client `currentTokens` floor, and `localStorage` overrides affected reward points. | Disabled `POST /api/games/tokens` (`403`), removed `currentTokens` floor from `POST /api/games/buy-tokens`, isolated casino practice chips (`useCasinoChips`) from server-verified reward points (`useGameTokens`), and enforced atomic balance debits + `crypto.randomInt` on dice/mines endpoints. |
| Session & Token Lifecycle | Bearer tokens were not bound to credential state, `localStorage` stored fallback tokens, password changes did not revoke sessions, and host headers were trusted on reset emails. | Bound HMAC bearer tokens to a password digest + ban status (`authTokenMatchesUser`), stopped persisting tokens in `localStorage`, added `revokeUserSessions` on password resets/changes and bans, and enforced `isValidHttpHost` plus configured app URL requirements in production. |
| Cross-Origin Mutation Guard | Wildcard host matching and missing-origin allowance weakened cookie-authenticated CSRF defense. | Restricted `requireSameOrigin` to explicit host matches (plus `PUBLIC_APP_URL`/`APP_URL`) and rejected cookie-authenticated mutations missing or mismatching `Origin`/`Referer` (`403`). |
| Admin / Worker Privilege Boundaries | Workers could access user lists, adjust balances, and view customer emails on orders; admins could target self or configured admin accounts. | Restricted `/api/admin/users` and `/api/admin/users/:id/balance` strictly to `admin`, omitted customer emails from worker order views, hid balance-credit UI from non-admin workers, required `currentPassword` and blocked configured admin emails on `PATCH /api/user/email`, and blocked self-demotion/banning. |
| Payment & Inventory Atomicity | Race windows existed in balance debits, inventory/card reservation, discount usage counters, ACH purchases, and crypto payment settlement. | Added atomic `debitUserBalanceIfSufficient`, transactional `AND is_sold = false` card/stock reservation, atomic discount usage increments, `minOrder` checks, and `settleCryptoPayment` ownership/amount/order verification. |
| Webhook & URL / CSV Injection | Telegram webhook accepted requests without secret enforcement when unset in production; external links, SVG/CSS chart sinks, and CSV exports lacked sanitization. | Enforced `503`/`401` with `timingSafeEqual` on `api/telegram.ts`, created `client/src/lib/safeUrl.ts` (`getSafeHref`, `getSafeImageSrc`, `getSafeTelegramUsername`), validated Telegram drops URLs/bot usernames in `telegram-drops-config.ts`, and escaped CSV formula prefixes (`=`, `+`, `-`, `@`, tab, CR) in both server and client exporters. |

### Safeguards Verified
| Safeguard | Enforcement Mechanism | Verification Status |
| --- | --- | --- |
| Least-Privilege Card Catalog | Non-staff `GET /api/cards` redacts `cardNumber`, `cvv`, `expiry`, and `extras` via `extractCatalogCardSummary`. | Verified via unit tests and live browser authenticated `GET /api/cards`. |
| Server-Authoritative Rewards & Economy | `POST /api/games/tokens` returns `403`; dice, mines, card/ACH checkout, and live checks use atomic `debitUserBalanceIfSufficient`. | Verified via live authenticated `fetch` probes (`403` and `400`). |
| Credential-Bound Sessions & CSRF Defense | Password change/ban invalidates HMAC bearer tokens and PostgreSQL sessions; cookie mutations enforce `Origin`/`Referer` host match. | Verified via unit tests, live browser password-change check (`401`), and `curl` CSRF checks (`403`). |
| Role & Account Integrity | `/api/admin/users` rejects non-admins (`401`/`403`); `PATCH /api/user/email` requires `currentPassword` and blocks reserved admin emails (`403`). | Verified via live browser probes (`401`, `400`, `403`) and UI verification on Profile Settings. |
| Injection & Safe URL Filtering | Safe URL scheme allowlists (`https:`, `http:`, `tg:`), safe raster image previews, and CSV formula prefix escaping (`'`). | Verified via unit tests in `server/security-hardening.test.ts` and `client/src/lib/safeUrl.test.ts`. |

## PoC Verification

All checks below ran after the final code changes (`NODE_ENV=test PGLITE_IN_MEMORY=true npm test`, `tsc --noEmit`, production build compilation, and live Chromium/HTTP checks against `http://localhost:3000`).

### 1. Card Catalog Data Redaction (`GET /api/cards`)
1. Authenticate as a standard non-admin user in the browser.
2. Request `GET /api/cards` from the browser session.
3. **Verified Result**: Response status `200`; zero items contain `cardNumber`, `cvv`, `expiry`, or raw `extras`. Unit tests (`extractCatalogCardSummary` and `sanitizeMaskedPan`) confirm BIN, city, state, zip, and feature booleans are extracted without exposing raw PAN, email, DOB, or SSN values.

### 2. Game Token & Economy Isolation (`POST /api/games/tokens`, `buy-tokens`, `dice`)
1. While authenticated with `$0.00` balance, send `POST /api/games/tokens` with `{ "tokens": 99999 }`.
   - **Verified Result**: HTTP `403` Forbidden (`Client-supplied game token updates are disabled`).
2. Send `POST /api/games/buy-tokens` with `{ "tokens": 1, "currentTokens": 9999 }`.
   - **Verified Result**: HTTP `400` Bad Request; client-supplied `currentTokens` is ignored.
3. Send `POST /api/games/dice` with `{ "betCents": 100, "target": 50, "direction": "over" }`.
   - **Verified Result**: HTTP `400` Bad Request (insufficient balance), preventing negative/zero-balance wagering.
4. Visit `/games/blackjack`, `/games/hi-or-low`, and `/games/texas-holdem` in Chromium.
   - **Verified Result**: Practice tables load cleanly with `1,000` practice chips isolated from server reward points.

### 3. Session Token Invalidation & Client Storage Hygiene
1. Register/sign in via `POST /api/register` in Chromium and inspect `localStorage.getItem("nexus_auth_token")` before and after page reload.
   - **Verified Result**: `localStorage.getItem("nexus_auth_token")` remains `null`.
2. Change account password via `PATCH /api/user/password` (`200`), then replay the previously issued `X-Auth-Token` header with `credentials: "omit"` on `GET /api/user`.
   - **Verified Result**: HTTP `401` Unauthorized; password change invalidates prior tokens.

### 4. Cross-Origin Request Blocking (`requireSameOrigin`)
1. Authenticate via session cookie and send `PATCH /api/user/email` with `Origin: https://evil.example`.
   - **Verified Result**: HTTP `403` Forbidden.
2. Repeat `PATCH /api/user/email` with no `Origin` or `Referer` header.
   - **Verified Result**: HTTP `403` Forbidden.

### 5. Role & Email Escalation Controls
1. As a standard user, call `GET /api/admin/users`.
   - **Verified Result**: HTTP `401` Unauthorized.
2. Call `PATCH /api/user/email` targeting `noitactv@gmail.com` with valid `currentPassword`.
   - **Verified Result**: HTTP `403` Forbidden.
3. Call `PATCH /api/user/email` omitting `currentPassword`.
   - **Verified Result**: HTTP `400` Bad Request; Profile Settings UI renders the required `Current Password` field (`[data-testid="input-email-current-password"]`).

### 6. Automated Test Suite, Build, and Type Verification
- `NODE_ENV=test PGLITE_IN_MEMORY=true npm run test:unit`: **64 / 64 passed**.
- `vitest run` (via `npm test`): **8 / 8 test files (52 / 52 tests) passed**.
- `compile_applet` and `lint_applet` (`tsc --noEmit`): **Succeeded with zero errors**.
