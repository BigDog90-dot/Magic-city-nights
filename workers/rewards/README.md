# mcn-rewards: optional accounts + Magic City Rewards points

A Cloudflare Worker (free plan, no runtime dependencies) for the site's optional sign-in. Spec: [`docs/points-system.md`](../../docs/points-system.md) section 1.

- **Identity:** email and password accounts. Passwords are PBKDF2-SHA256 hashes with a random 16-byte salt; the password itself is never stored. Sessions are random 32-byte tokens, stored by their SHA-256 hash, and expire after 30 days. Accounts, sessions and rate limits live in **KV** (`ACCOUNTS`).
- **Points:** an append-only **ledger** keyed by the account's `uid`. Every write is `INSERT OR IGNORE` on an `idem_key`, so retries and double taps never pay twice. Admins cancel a row by voiding it; rows are never deleted, except when someone asks for their account to be deleted. The balance is the sum of the quarter's non-voided rows, so the quarterly reset needs no job.
- **Store interface:** `src/points-store.js` has a **D1** store (`POINTS`, recommended) and a **KV** store with the same methods. D1 is used when `POINTS` is bound. To launch without D1, delete the `[[d1_databases]]` block or set `POINTS_STORE = "kv"`. A Supabase or Google Sheet store would only need the same methods.
- **CORS:** only `https://magiccitynights.com` and `https://www.magiccitynights.com`, plus anything in `ALLOWED_ORIGINS`. Requests from other sites get a 403.
- **Rate limits:** 20 login attempts per IP and 5 wrong passwords per email every 15 minutes; 5 new accounts per IP per hour.

## Point actions

| action | points | how it's earned | status |
|---|---|---|---|
| `search` | 5 | site, up to 2 different searches a day (the text is stored as a hash) | live (same as on-device v1) |
| `save` | 10 per spot | site, up to 3 spots a day, each spot once a quarter | live |
| `share` | 25 | site, 1 a day | live |
| `migration` | what the device had, within the rules below | first sign-in on a device, once per device | live |
| `admin_adjust` | any, + or − (balance never goes below 0) | admin page only, note required | live |
| `newsletter_open` | **10 (PROPOSED)** | admin page only | not approved |
| `event_checkin` | **50 (PROPOSED)** | admin page only. Member door codes (`/api/points/checkin`) exist but stay **off** until `REWARDS_RULES` has `"checkinEnabled": true` | not approved |
| `referral` | 25 to the referrer | sign-up with the referrer's code (`ref`): paid only when the friend **becomes a member** (creates an account), never on a link click. Referrer must be active and not the same email; max 5 paid per quarter (`rules.referral.referralsPerQuarter`, HOUSTON DECISION). Outside the daily caps | live |
| `referral_join` | 25 to the new member | same sign-up, once per member ever (`ref:new:<uid>`). A device that already added its own 25 (device mode, after the site's email signup form succeeded) has it taken out of the migration, so it isn't paid twice | live |
| `share_post` | set by admin | admin page only | not approved |

The site can only earn `search`, `save` and `share` through `/api/points/earn`; referral rows are written only by sign-up. Claims and referral bonuses are for members only (`email_verified` is still required to claim). Anything else sent to `/api/points/earn` is ignored. The proposed amounts are in `DEFAULT_RULES.proposed` (`src/points.js`) and only prefill a suggestion in the admin page. The live points and caps must match `REWARDS_CONFIG` in `index.html`; change both together, or override them with the `REWARDS_RULES` var.

**First sign-in on a device** (`/api/points/migrate`): only the current quarter's points move. Today's device activity is held to today's caps along with whatever the account already earned today. Earlier days can't be checked one by one, so they move as one `migration` row, capped at 100 × the days since the device started. A spot saved on both the device and the account only counts once.

**Claims** (`/api/points/claim`) work only between the 9th and 15th of the quarter's last month, at 1,000+ points, and when the member's email is marked verified. Sign-up does **not** prove someone owns the email. The admin page shows every member as **NOT verified** until you reply to their claim email from magiccitynightsbhm@gmail.com and they answer. The site's claim email (mailto) still works as before; when a member is signed in, it also logs the claim on the account.

## Routes

Member routes use `Authorization: Bearer <session token>`: `POST /api/accounts/signup | login | logout`, `GET /api/points/me` (aliases `/api/accounts/me` and `/api/rewards`), `POST /api/points/earn` (alias `/api/rewards/earn`), `POST /api/points/migrate` (alias `/api/rewards/sync`), `POST /api/points/claim`, `POST /api/points/checkin`.

Admin routes use `Authorization: Bearer <ADMIN_TOKEN>`: `GET /admin/points/members`, `GET /admin/points/member`, `POST /admin/points/award | void | status | verify`, `GET|POST /admin/checkin-codes`, `GET /admin/redemptions`, `POST /admin/redemptions/update`, `GET /admin/export.csv`, `POST /admin/delete-account`. There's also `GET /health`.

The site pages are `signin.html`, `profile.html` and `admin.html`. The admin page isn't linked anywhere and is marked `noindex`; it asks for the API URL and `ADMIN_TOKEN` and keeps them in that browser tab only.

## Password hashing and the free plan's 10 ms CPU limit

Measured on Nov 30, 2026 on this project's build box (Intel Xeon). These are local numbers, not Cloudflare's:

| PBKDF2 iterations | Node 24 CPU per hash | extra time per login in local `wrangler dev` (workerd) |
|---|---|---|
| 100,000 (default) | ~14 ms | ~17 ms |
| 50,000 | ~7 ms | ~9 ms |
| 20,000 | ~3 ms | n/a |

The Workers free plan allows **10 ms CPU per request**, and sign-up and login each run one hash. At 100,000 iterations they will probably go over it, and Cloudflare may cut those requests off. You can either:

1. set `PBKDF2_ITERATIONS = "50000"` in `wrangler.toml` (fits the limit, still salted PBKDF2), or
2. move to Workers Paid ($5 a month at the time of writing; check Cloudflare's pricing), whose CPU limit is much higher.

Every user record keeps its own iteration count, so changing the number later doesn't break existing passwords. Login and sign-up are the only routes that hash.

## Deploy (Houston, when you're ready)

Run these from this folder (`workers/rewards`) on a computer with Node 22.5 or newer:

1. `npm test` (all tests should pass).
2. `npx wrangler login`
3. `npx wrangler kv namespace create ACCOUNTS`, then paste the id into `wrangler.toml`.
4. Points store. **D1 (recommended):** run `npx wrangler d1 create mcn-points`, paste the `database_id` into `wrangler.toml`, then run `npm run db:remote` to create the tables from `schema.sql`. **Or KV only:** delete the `[[d1_databases]]` block.
5. Decide on `PBKDF2_ITERATIONS` (see above).
6. `npx wrangler secret put ADMIN_TOKEN`, and paste a long random password (16+ characters). Keep it private; it opens the admin page.
7. `npx wrangler deploy`. It prints a URL like `https://mcn-rewards.<your-subdomain>.workers.dev`. Check that `<url>/health` shows `{"ok":true,...}`.
8. In the site repo, paste that URL into `accounts-config.js` (`apiUrl`) and commit. That one file feeds `index.html`, `signin.html`, `profile.html` and `admin.html`. Until it's set, the site keeps Rewards on each device exactly as before, and the sign-in and profile pages say "Accounts are coming soon."
9. Test on your phone: create an account at https://magiccitynights.com/signin.html, do a search, then open https://magiccitynights.com/profile.html. Then open https://magiccitynights.com/admin.html, enter the Worker URL and `ADMIN_TOKEN`, and look up your email.

**Deleting an account on request:** `curl -X POST <url>/admin/delete-account -H "Authorization: Bearer <ADMIN_TOKEN>" -H "Content-Type: application/json" -d '{"email":"them@example.com"}'` removes the login, the ledger rows and any claims.

## Local testing

```
npm run db:local          # creates the D1 tables in .wrangler/ (local only)
npx wrangler dev --var ALLOWED_ORIGINS:http://127.0.0.1:8793 --var ADMIN_TOKEN:local-admin-token-1234
```

Serve the site on that origin (for example `python3 -m http.server 8793` from the repo root). In the browser console, run `localStorage.setItem("mcn-accounts-api","http://127.0.0.1:8787")` to point that one browser at the local Worker without editing `accounts-config.js`. Remove it with `localStorage.removeItem("mcn-accounts-api")`.

Kit stays newsletter-only. The Kit webhook and the newsletter-opens cron in the spec (section 1.7) aren't built yet.
