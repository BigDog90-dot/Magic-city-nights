# Magic City Rewards: Accounts + Points System Plan

**Date: November 30, 2026** · Status: **draft for Houston's review** (docs only, nothing here is live)

This plan covers optional sign-up, a points ledger tied to each account, a profile page, an admin side for manual awards, and how Kit fits in. It builds on the email-and-password account Worker (`workers/rewards/`, `ACCOUNTS_CONFIG.apiUrl`) that is being built alongside this doc.

**Houston's decision (Nov 30, 2026):** there's one login, the Magic City Nights account (email + password). Kit stays newsletter-only, and there's no separate Kit, Supabase or magic-link login.

How to read this doc:

- **Verified** means the figure was read from the vendor's own docs or pricing page on Nov 30, 2026, with a link.
- **PROPOSED** means a number or behavior that Houston still has to approve. It's a suggestion, not a fact.
- **UNVERIFIED** means something not confirmed against an official source this session. Check it before relying on it.

Mockups (not linked from the live site): [`docs/mockups/signup.html`](mockups/signup.html), [`docs/mockups/profile.html`](mockups/profile.html), [`docs/mockups/admin.html`](mockups/admin.html).

---

## 1. Implementation contract (for the account-build worker)

This section is the spec. Everything after it is background and reasoning.

### 1.1 Identity: accounts are the source of truth

- An account is the `user:<email>` record in the `mcn-rewards` Worker's KV (`{ uid, email, salt, hash, iter, created }`, PBKDF2-SHA256). Sessions are `sess:<sha256(token)>` with 30-day expiry. **No change to that.**
- **Every points row is keyed by `uid`** (the 16-character base64url id the Worker mints at signup), with `email` copied alongside for the admin view. Points never key on a device or a Kit id.
- Email is lowercased and trimmed (`normalizeEmail`) everywhere, including when matching Kit subscribers.
- Sign-up stays optional. Signed-out visitors keep the current on-device Rewards v1 (`mcn-rewards-v1`) exactly as today.

### 1.2 Storage: D1 in the same Worker (recommended)

Add one D1 database bound to the existing `mcn-rewards` Worker. Accounts and sessions stay in KV, and points move into D1 as an append-only ledger. See section 3 for why.

`wrangler.toml` addition:

```toml
[[d1_databases]]
binding = "POINTS"
database_name = "mcn-points"
database_id = "REPLACE_WITH_D1_DATABASE_ID"   # npx wrangler d1 create mcn-points
```

Schema (SQLite / D1). Save it as `workers/rewards/schema.sql` and apply with `npx wrangler d1 execute mcn-points --remote --file=schema.sql`:

```sql
-- One row per account that has touched Rewards. Mirrors KV identity; KV stays the source of truth for login.
CREATE TABLE IF NOT EXISTS members (
  uid              TEXT PRIMARY KEY,               -- same uid as KV user:<email>
  email            TEXT NOT NULL UNIQUE,           -- lowercased
  first_name       TEXT,                           -- optional
  referral_code    TEXT NOT NULL UNIQUE,           -- e.g. "MCN-7KQ2"; shown on profile
  referred_by      TEXT REFERENCES members(uid),   -- uid of referrer, set once at signup
  email_verified   INTEGER NOT NULL DEFAULT 0,     -- 1 after verification (see 1.6); required before payout
  kit_subscriber_id INTEGER,                       -- Kit v4 subscriber id when matched by email, else NULL
  kit_state        TEXT,                           -- 'active' | 'inactive' | 'unsubscribed' | 'bounced' | 'complained' | NULL
  kit_opens_seen   INTEGER NOT NULL DEFAULT 0,     -- last "opened" total pulled from Kit subscriber stats
  status           TEXT NOT NULL DEFAULT 'active', -- 'active' | 'held' (fraud review) | 'banned'
  created_at       TEXT NOT NULL,                  -- ISO 8601 UTC
  updated_at       TEXT NOT NULL
);

-- Append-only points ledger. Balance = SUM(points) of non-voided rows for the current quarter.
CREATE TABLE IF NOT EXISTS ledger (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  uid          TEXT NOT NULL REFERENCES members(uid),
  email        TEXT NOT NULL,                      -- copy for the admin view / CSV
  action       TEXT NOT NULL,                      -- see 1.4 action names
  points       INTEGER NOT NULL,                   -- negative allowed only for admin_adjust
  quarter_id   TEXT NOT NULL,                      -- "2027-01" etc., same ids as REWARDS_CONFIG.quarters
  day          TEXT NOT NULL,                      -- "YYYY-MM-DD" America/Chicago, used for daily caps
  ref          TEXT,                               -- what it was for: search text hash, spot id, share key, event id, broadcast id, referee uid
  source       TEXT NOT NULL,                      -- 'site' | 'admin' | 'kit' | 'checkin' | 'migration' | 'referral'
  note         TEXT,                               -- admin reason, required when source = 'admin'
  idem_key     TEXT NOT NULL UNIQUE,               -- dedupe key, see 1.4; INSERT OR IGNORE on this
  voided       INTEGER NOT NULL DEFAULT 0,         -- 1 = cancelled by admin (never DELETE rows)
  voided_note  TEXT,
  created_by   TEXT NOT NULL DEFAULT 'system',     -- 'system' | 'admin'
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_uid_q   ON ledger(uid, quarter_id);
CREATE INDEX IF NOT EXISTS ledger_uid_day ON ledger(uid, day, action);

-- Event check-in codes Houston creates in admin and shows at the door / on a flyer.
CREATE TABLE IF NOT EXISTS checkin_codes (
  code        TEXT PRIMARY KEY,                    -- 6-8 chars, uppercase, no 0/O/1/I
  event_id    TEXT NOT NULL,                       -- id from events.json
  label       TEXT,                                -- e.g. "Christmas at Candle Cow Bar"
  points      INTEGER NOT NULL,
  valid_from  TEXT NOT NULL,                       -- ISO 8601 UTC
  valid_until TEXT NOT NULL,
  max_uses    INTEGER,                             -- NULL = unlimited
  uses        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);

-- Gift card claims. Points are not deducted here; a claim locks the quarter for that member.
CREATE TABLE IF NOT EXISTS redemptions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  uid         TEXT NOT NULL REFERENCES members(uid),
  email       TEXT NOT NULL,
  quarter_id  TEXT NOT NULL,
  points      INTEGER NOT NULL,                    -- balance at claim time
  reward      TEXT NOT NULL,                       -- "$50 Amazon gift card" (from REWARDS_CONFIG.reward)
  claim_code  TEXT NOT NULL,                       -- MCN-XXXX-XXXX, same format as v1
  status      TEXT NOT NULL DEFAULT 'requested',   -- 'requested' | 'approved' | 'sent' | 'denied'
  admin_note  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (uid, quarter_id)                         -- one claim per person per quarter
);

-- Kit webhook deliveries already processed (Kit retries; dedupe on each event's id).
CREATE TABLE IF NOT EXISTS kit_events (
  event_id    TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  received_at TEXT NOT NULL
);
```

### 1.3 API endpoints (all on the `mcn-rewards` Worker)

The existing routes stay as they are: `/api/accounts/signup | login | logout`, `/api/rewards`, `/api/rewards/sync`, `/api/rewards/earn`, `/admin/delete-account` and `/health`. The new or changed routes below are JSON in and JSON out, with the same CORS and origin rules as today.

**Member routes** (`Authorization: Bearer <session token>`):

| Method + path | Body / query | Returns | Notes |
|---|---|---|---|
| `POST /api/accounts/signup` | add optional `ref` (referral code), `first_name`, `newsletter` (bool) | unchanged + `member` | Creates the `members` row. `ref` sets `referred_by` once. If `newsletter` is true, the Worker adds the email to Kit (see 1.7). |
| `GET /api/points/me` | `?quarter=YYYY-MM` | `{ ok, uid, email, first_name, quarterId, balance, goal, dayMax, today: { search, save, share }, recent: [ledger rows, newest 20], referral_code, kit_state, email_verified, claim: null \| { status, created_at } }` | Powers the profile page and header pill. |
| `POST /api/points/earn` | `{ quarterId, events: [{ action, ref }] }` (max 25) | `{ ok, balance, gained, maxed }` | Site actions only: `search`, `save`, `share`. Same caps and rules as `applyEarn` today. Can stay as an alias of `/api/rewards/earn`. |
| `POST /api/points/checkin` | `{ code }` | `{ ok, balance, gained, event_label }` | Validates window, `max_uses`, one per member per event. |
| `POST /api/points/migrate` | `{ quarterId, local }` | `{ ok, balance, imported, reason }` | Same rules as today's `/api/rewards/sync` → `mergeDevice`. Writes one `migration` row with `idem_key = "dev:" + local.code`. |
| `POST /api/points/claim` | `{ quarterId }` | `{ ok, claim }` | Only inside `claimOpen..claimClose`, only if balance ≥ goal and `email_verified = 1`. Creates the `redemptions` row. |

**Admin routes** (`Authorization: Bearer <ADMIN_TOKEN>`, the same secret as `/admin/delete-account`):

| Method + path | Body / query | Returns |
|---|---|---|
| `GET /admin/points/members` | `?q=<email part>&quarter=YYYY-MM&limit=50` | `[{ uid, email, first_name, balance, status, kit_state, email_verified, created_at }]` sorted by balance desc |
| `GET /admin/points/member` | `?email=` | member + full ledger for the quarter + redemptions |
| `POST /admin/points/award` | `{ email, action, points, ref?, note }` | new ledger row. `note` required. Ledger key `idem_key = "admin:" + client-generated UUID` stops a double tap. |
| `POST /admin/points/void` | `{ ledger_id, note }` | sets `voided = 1`. Rows are never deleted. |
| `POST /admin/points/status` | `{ email, status }` | hold, ban or reactivate a member |
| `POST /admin/checkin-codes` | `{ event_id, label, points, valid_from, valid_until, max_uses? }` | `{ code }` |
| `GET /admin/checkin-codes` | `?active=1` | list |
| `GET /admin/redemptions` | `?status=requested&quarter=` | list |
| `POST /admin/redemptions/update` | `{ id, status, admin_note }` | updated row |
| `POST /admin/kit/sync` | none | Runs the Kit match + opens pull now (same as the cron). Returns counts. |
| `GET /admin/export.csv` | `?quarter=` | ledger CSV (opens in Google Sheets) |

**Kit webhook** (no bearer; verified by signature):

| Method + path | Notes |
|---|---|
| `POST /hooks/kit` | Verify `X-Kit-Signature` (HMAC-SHA256 of `"{t}.{raw_body}"` with the endpoint secret, stored as Worker secret `KIT_WEBHOOK_SECRET`). Reject timestamps older than 5 minutes. Dedupe on each event `id` in `kit_events`. Return 2xx fast. Handles `subscriber.activated`, `subscriber.unsubscribed`, `subscriber.bounced`, `subscriber.complained` → update `members.kit_state`/`kit_subscriber_id` for a matching email. **Never creates an account.** |

**Cron** (the free plan allows 5 cron triggers per account, and `mcn-push` already uses 1): `15 * * * *` (hourly) runs the same job as `/admin/kit/sync`. Each run handles at most about 20 members, at two Kit calls each, because the free plan allows 50 subrequests per invocation. It keeps a cursor so every member is covered roughly every few hours, and newsletter-open points still land the same day.

New Worker secrets: `KIT_API_KEY` (Kit v4 API key, header `X-Kit-Api-Key`), `KIT_WEBHOOK_SECRET`. New var: `KIT_FORM_ID` (numeric Kit form id for the newsletter. Houston copies it from Kit; it is **not** the `1e025ae7f2` embed uid).

### 1.4 Action names, points and caps

The first three match `REWARDS_CONFIG` in `index.html` and `DEFAULT_RULES` in `workers/rewards/src/core.js` today. The rest are **PROPOSED** until Houston approves them. Keep them in `REWARDS_RULES` so he can change numbers without code.

| `action` | Points | Cap | `idem_key` | Source | Status |
|---|---|---|---|---|---|
| `search` | 5 | 2 per day (distinct, 3+ chars) | `search:<uid>:<day>:<hash(q)>` | site | **Live in v1** |
| `save` | 10 per spot | 3 spots per day; each spot once per quarter | `save:<uid>:<quarter>:<spotId>` | site | **Live in v1** |
| `share` (sharing a plan or post) | 25 | 1 per day | `share:<uid>:<day>` | site | **Live in v1** |
| `newsletter_open` | **10 (PROPOSED)** | 1 per day, max 4 per week (**PROPOSED**) | `open:<uid>:<day>` | kit (cron) | New |
| `event_checkin` | **50 (PROPOSED)** | 1 per event; code must be in its window | `checkin:<uid>:<event_id>` | checkin | New |
| `referral` | **25** to the referrer (approved) | Paid only when someone **becomes a member** through the referrer's unique link (creates an account with `ref`). Not on a click or a visit, and not for earning points on a device. Once per new member, ever. Referrer must be an active member; max 5 paid per quarter (**HOUSTON DECISION**, from 1.4). Outside the 65-a-day max. | `ref:by:<referee_uid>` | referral | **Live** |
| `referral_join` | **25** to the new member (approved) | Same trigger, once per member, ever. Device mode (no accounts yet): the device adds its own 25 only after the site's email signup form succeeds following a `?ref` visit; checked against the Kit list at claim. The referrer's 25 can't be paid in device mode. | `ref:new:<uid>` | referral | **Live** |
| `migration` | whatever `mergeDevice` allows | once per device code | `dev:<deviceCode>` | migration | New table, same rule |
| `admin_adjust` | any (+/-) | n/a, note required | `admin:<uuid>` | admin | New |

Daily max from site actions is **65** (10 + 30 + 25), about 16 active days to 1,000. New actions sit outside that cap, so Houston must accept that 1,000 points can come faster (see Open decisions).

Balance query:

```sql
SELECT COALESCE(SUM(points),0) AS balance FROM ledger WHERE uid = ?1 AND quarter_id = ?2 AND voided = 0;
```

Daily cap check (per action):

```sql
SELECT COUNT(*) FROM ledger WHERE uid = ?1 AND day = ?2 AND action = ?3 AND voided = 0;
```

Writes use `INSERT OR IGNORE` on `idem_key`, so retries and double taps never double-pay.

### 1.5 Quarters and resets

The quarter ids and dates come from `REWARDS_CONFIG.quarters` (claims for the first quarter are Jan 9–15, 2027). The quarterly reset doesn't need a delete job, because balance is scoped by `quarter_id`. Ledger rows stay as history.

### 1.6 Email verification (gap in the current account build)

Today's signup doesn't prove the person owns the email. That's fine for browsing, but **a gift card must not go to an unverified email**. Minimal v1, no new email infrastructure:

- At claim time, Houston replies to the claim from `magiccitynightsbhm@gmail.com`, the same manual check the v1 claim flow already uses. When it checks out, he sets `email_verified = 1` from admin.
- Later: send a code with a transactional email service. That's a new vendor and decision, so it's out of scope here.

### 1.7 Kit sync (newsletter-only, optional)

- **Sign-up checkbox "Also get the newsletter"** (unchecked by default). If checked, the Worker calls `POST https://api.kit.com/v4/forms/{KIT_FORM_ID}/subscribers` with the email, which is the same Kit form the site's embed uses. Kit's form settings then decide whether a confirmation email goes out. The site's existing Kit embed (`#signup`, uid `1e025ae7f2`) stays untouched.
- **Match accounts to Kit subscribers** (cron and `/admin/kit/sync`). For each member with no `kit_subscriber_id`, call `GET /v4/subscribers?email_address=<email>` and store the id and state.
- **Newsletter opens** (cron). For matched, active members, call `GET /v4/subscribers/{id}/stats` and compare the returned opened total with `kit_opens_seen`. If it went up, write one `newsletter_open` row for today (capped), then store the new total.
- **Optional write-back.** Tag members in Kit with a "Rewards member" tag (`POST /v4/tags/{tag_id}/subscribers` by email), so Houston can send members-only broadcasts. Custom fields (for example a points balance) are possible with `PUT /v4/subscribers/{id}` `fields`, but **not recommended**, since it's one API call per change.

---

## 2. What Houston asked for, mapped

| Requirement | How this plan meets it |
|---|---|
| 1. Sign-up optional | Signed-out visitors keep on-device Rewards v1. The header shows a small "Sign in", and a "Join Rewards" card never blocks anything. |
| 2. Build on what exists | Identity is the account Worker already being built. Kit stays the newsletter and is only called through its API, with no new email system. |
| 3. Points tied to each person | The `ledger` table is keyed by account `uid` (and email). Manual awards come from admin first; the Kit opens cron and check-in codes come later. |
| 4. Opens, check-ins, referrals, shares | `newsletter_open`, `event_checkin`, `referral`, `share` (sections 1.4 and 6). |
| 5. Profile shows balance | `GET /api/points/me` feeds the profile page (mockup: `docs/mockups/profile.html`). |
| 6. Obvious value, not a data grab | Sign-up page leads with the reward and perks. It asks only for email and password, with first name optional and the newsletter unchecked by default. |
| 7. Solo founder, phone-first | One Worker, one free Cloudflare account Houston already uses for push, and an admin page that works on a phone. No servers and no monthly bill at current size. |

---

## 3. Stack research: where should points live?

Identity is settled (account Worker). The question is only the **points store**.

### 3.1 Free-tier limits (verified Nov 30, 2026 from official pages)

| Option | Free-tier limits that matter here | Source |
|---|---|---|
| **Cloudflare Workers** (already used by `mcn-push` and `mcn-rewards`) | 100,000 requests/day; **10 ms CPU per request**; 50 subrequests per request; 5 cron triggers per account | [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| **Workers KV** (what `mcn-rewards` uses now) | 100,000 key reads/day; **1,000 key writes/day**; 1,000 deletes/day; 1,000 list requests/day; 1 GB stored. Limits reset 00:00 UTC; over the limit, writes fail. Reads are eventually consistent: "changes may take up to 60 seconds or more to be visible in other global network locations." | [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/), [How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/) |
| **Cloudflare D1** (SQLite) | 5 million rows read/day; **100,000 rows written/day**; 5 GB total storage; 10 databases. Limits reset 00:00 UTC; over the limit, queries error. No egress charges. Paid plan: first 50 million writes/month included. | [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| **Supabase** (Postgres) | Free: 500 MB database, 50,000 monthly active users, 5 GB egress, unlimited API requests, 2 active projects. **Free projects are paused after 1 week of inactivity.** Pro from $25/month. | [Supabase pricing](https://supabase.com/pricing) |
| **Google Sheets + Apps Script** | Consumer (gmail.com) quotas: 6 min per execution; 30 simultaneous executions per user; triggers total runtime 90 min/day; URL Fetch 20,000/day. Quotas are "subject to elimination, reduction, or change at any time, without notice." | [Apps Script quotas](https://developers.google.com/apps-script/guides/services/quotas) |
| **Firebase** (Firestore, Spark plan) | 1 GiB stored; 50K document reads/day; 20K writes/day; 20K deletes/day; 10 GiB egress/month. Cloud Functions need the Blaze (pay-as-you-go) plan. | [Firebase pricing](https://firebase.google.com/pricing) |
| **Airtable** | Free plan: 1,000 records per base. Team $20/user/month billed annually. API call limits on the free plan: **UNVERIFIED** (not on the pricing page this session). | [Airtable pricing](https://airtable.com/pricing) |

### 3.2 Comparison

| | D1 in the same Worker | KV (as built) | Supabase | Google Sheet + Apps Script | Firebase | Airtable |
|---|---|---|---|---|---|---|
| New vendor or account | No | No | Yes | No (his Google) | Yes | Yes |
| Identity fits the account Worker | Yes, same code | Yes | Needs a service key in the Worker; Supabase Auth unused | Worker → Apps Script web app call | Needs a service account in the Worker | Needs an API token |
| Daily write headroom for points | 100,000 rows | **1,000 keys, shared with sessions and rate limits** | Not a daily cap (500 MB size cap) | Script runtime quota | 20K writes | 1,000 records **total** |
| Ledger, caps and dedupe | SQL, `UNIQUE` idem keys | One JSON blob per user, last write wins | SQL + RLS | Manual locking (`LockService`); weak | Docs + rules | Weak |
| Admin from a phone | Admin page on the Worker | Same, harder queries | Supabase dashboard (good) | **Sheet app (best for viewing)** | Console (OK) | App (good) |
| Risk | Low | KV write ceiling; 60 s staleness across locations | Free project pause after 1 week idle; second set of keys | Quotas can change "without notice"; slow; public web-app URL | Billing plan for functions | Record cap |

### 3.3 Recommendation

**Keep points inside the account Worker and store them in Cloudflare D1, not Supabase or a Sheet.** Accounts already live in that Worker. One deploy, one Cloudflare account and one admin secret is the lightest setup a solo founder can run from a phone, with $0 at current size.

The KV store that the account build uses today works for a pilot, but its free tier allows only 1,000 writes a day, shared with sessions and rate limits. At roughly 100 active members earning a few times a day, it would hit that ceiling. D1 allows 100,000 row writes a day and gives a real ledger with duplicate-proof keys.

Supabase and Sheets would each add a second system and a second set of secrets for no gain. Supabase free projects also pause after a week of inactivity, and a Sheet can't safely take writes from the public site. Use Google Sheets only as a **view**: the admin "Export CSV" opens in Sheets.

Supabase or Postgres is the upgrade path if Rewards ever outgrows D1, and the schema in 1.2 ports nearly as-is.

### 3.4 Auth note

- **Chosen:** email + password in the account Worker (PBKDF2-SHA256, 100,000 iterations, 30-day sessions, rate-limited login and signup).
- **Dropped:** magic-link login and Kit-as-identity, per Houston's decision. Kit has no login API for this, and email-only identity would need a sender anyway.
- **Risk to test (UNVERIFIED):** the Workers Free plan allows 10 ms CPU per request, and PBKDF2 at 100,000 iterations may go over it on signup and login. Cloudflare's limits page says isolates have "some built-in flexibility" for occasional overruns but terminate consistent ones (Error 1102). The account worker should measure signup and login CPU in `wrangler tail` or the dashboard before launch. If it consistently goes over, the options are fewer iterations (a security trade-off Houston would need to accept) or the Workers Paid plan.

---

## 4. Kit v4 API: verified integration points

All checked on Nov 30, 2026 against [developers.kit.com](https://developers.kit.com/api-reference/overview) and its [v4 OpenAPI spec](https://developers.kit.com/api-reference/v4.json). V4 is the stable version; V3 is deprecated.

| Topic | What Kit's docs say | Use here |
|---|---|---|
| Auth | Two methods: **API key** (header `X-Kit-Api-Key`, "for your own account") and **OAuth 2.0** (for App Store apps). Bulk endpoints (`/v4/bulk/*`) and purchase endpoints are OAuth-only. [Authentication](https://developers.kit.com/api-reference/authentication) | API key as a Worker secret. No bulk calls needed. |
| Rate limits | API key: **120 requests / 60 s**; OAuth token: 600 / 60 s. A 429 returns plain text `Retry later` with **no** `Retry-After`; back off up to 60 s. [Rate limits](https://developers.kit.com/api-reference/rate-limits) | At ~100 members, the hourly cron uses well under the limit. The tighter limit is the Worker's 50 subrequests per invocation on the free plan, so each run handles about 20 members and keeps a cursor. |
| Find subscriber | `GET /v4/subscribers` with `email_address` filter; `GET /v4/subscribers/{id}` | Match account email → `kit_subscriber_id`. |
| Add to newsletter | `POST /v4/forms/{form_id}/subscribers` (add by email); `POST /v4/subscribers` (create) | Sign-up checkbox. Uses the numeric form id. |
| Per-subscriber opens | `GET /v4/subscribers/{subscriber_id}/stats`: totals for sent, opened, clicked, bounced, open/click rates, `last_opened`, `last_clicked`; filter with `email_sent_after` / `email_sent_before`. [Subscriber stats](https://developers.kit.com/api-reference/subscribers/list-stats-for-a-subscriber) | **This is how opens are tracked.** Kit gives totals per subscriber, not a per-email open event. |
| Broadcast stats | `GET /v4/broadcasts/{id}/stats`, `GET /v4/broadcasts/stats`, `GET /v4/broadcasts/{id}/clicks`. These are aggregate, not per subscriber. | Admin dashboard numbers only. |
| Tags | `POST /v4/tags/{tag_id}/subscribers` (tag by email), `DELETE` same path, `GET /v4/subscribers/{id}/tags` | Optional "Rewards member" tag. |
| Custom fields | `GET/POST /v4/custom_fields`; set values with `PUT /v4/subscribers/{id}` `fields` keyed by field `key` | Optional; not recommended for live balances. |
| Webhooks | New-generation **webhook endpoints**: `POST /v4/webhook_endpoints` `{ url, events[] }`. Signed with `X-Kit-Signature: t=…,v1=…` (HMAC-SHA256 of `"{t}.{raw_body}"`). Retries at 30s, 2m, 15m, 1h, 4h, 12h, 24h (8 attempts). Dedupe on event `id`. [Event types](https://developers.kit.com/webhooks/event-types), [Signatures](https://developers.kit.com/webhooks/verifying-signatures), [Retries](https://developers.kit.com/webhooks/retries) | `/hooks/kit`. |
| Event availability | **Available:** `subscriber.created`, `subscriber.activated`, `subscriber.unsubscribed`, `subscriber.bounced`, `subscriber.complained`, `subscriber.subscribed_to_form`, `subscriber.tag_added`, `subscriber.tag_removed`, `subscriber.custom_field_value_updated`, `broadcast.sent`, and others. **Planned (not subscribable yet; API returns 422):** `subscriber.link_clicked`, `subscriber.email_opened`, `subscriber.product_purchased`. | Opens come from the stats cron until `subscriber.email_opened` ships; switch to the webhook then. |
| Plan eligibility | The overview says API use depends on "the authenticated account's plan is eligible". Which Kit plan Houston is on, and whether it includes API access: **UNVERIFIED**. | Houston checks Kit → Settings → Developer before launch. |

Caveat on opens: open tracking depends on a tracking pixel, and some mail apps load images automatically, which can inflate opens. That's general industry knowledge, not from Kit's docs. Keep `newsletter_open` points small and capped.

---

## 5. Migration of existing points

1. **On-device points (`mcn-rewards-v1`).** On first sign-in, the site sends the device state to `POST /api/points/migrate`, the same logic as today's `/api/rewards/sync` → `mergeDevice`. Only the current quarter counts. Today's activity is held to today's caps, and earlier days are capped at daily max × days since the device started. Each device code imports once. This writes one ledger row (`action = 'migration'`, `idem_key = 'dev:<code>'`). The device then shows the account balance.
2. **Account points already in KV (`rw:<uid>`)**, if the KV version goes live before D1. A one-time admin script reads each `rw:<uid>` and writes one `migration` row per account (`idem_key = 'kv:<uid>:<quarterId>'`), then leaves the KV key for 30 days as a backup.
3. **Signed-out visitors** are untouched. v1 keeps working on the device, and the claim flow still runs by email.
4. **Timing.** Rewards v1 started Nov 30, 2026, so there's very little to migrate. Moving before the first claim window (Jan 9–15, 2027) keeps it simple.

---

## 6. How each action is tracked

| Action | v1 (manual-first) | Automated later |
|---|---|---|
| Newsletter opens | Houston awards from admin after a broadcast (looks at Kit's broadcast report) | Daily cron: Kit subscriber stats delta → `newsletter_open`. Switch to the `subscriber.email_opened` webhook when Kit ships it. |
| Event check-ins | Houston creates a code in admin, shows it at the event or on the flyer; member types it on the profile page | Same, plus a QR that opens `magiccitynights.com/?checkin=CODE` (still requires sign-in) |
| Referrals | **Live.** The Rewards sheet shows the member's link `magiccitynights.com/?ref=MCN-XXXX`. A visit only remembers the code on the device (`mcn-ref-v1`, first link wins, own code ignored). The 25 + 25 is paid when the friend becomes a member: at account signup with `ref` (server pays both), or in device mode when the site's Kit form succeeds (device adds the friend's 25 only). Admin shows referred-by, count and people; Houston voids anything suspicious. | Optional: require `email_verified` before referral credit; pass `ref` to Kit once a custom field exists |
| Sharing posts/plans | Already automatic for signed-in members (`share`, 1 per day). Can't verify that a share was actually posted. | Unchanged |

---

## 7. Page concepts

### 7.1 Sign-up page (`docs/mockups/signup.html`)

```
+----------------------------------------------+
| <- Back to Magic City Nights                 |
|                                              |
|  MAGIC CITY REWARDS            (eyebrow)     |
|  Earn your way to a $50 Amazon gift card     |  <- Bodoni Moda, gold
|  Free. Optional. The site works without it.  |
|                                              |
|  [*] Points follow you to any phone/computer |
|  [*] Event check-ins and referrals earn more |
|  [*] Early heads-up on Birmingham events     |
|  [*] Ticket deals when partners offer them   |
|                                              |
|  [ Join ]  [ Sign in ]          (tabs)       |
|  Email     [______________________]          |
|  Password  [______________________] Show     |
|  First name (optional) [__________]          |
|  [ ] Also send me the newsletter             |  <- unchecked by default
|  Referral code (optional) [_______]          |  <- prefilled from ?ref=
|                                              |
|  [        Join Rewards        ]  (gold)      |
|                                              |
|  We use your email only for Rewards (and the |
|  newsletter if you tick the box). No selling.|
|  Privacy policy · Rewards terms              |
|  Not now, keep browsing ->                   |
+----------------------------------------------+
```

Validation: email format; password 8+ characters (`PASSWORD_MIN`); inline errors that say what to fix; button disabled while sending; 429 messages shown as-is ("Try again in an hour").

"Ticket deals" and "early heads-up" are **PROPOSED copy**. Only show them once Houston actually has them. Affiliate partners haven't approved discounts (see `docs/affiliate-programs.md`).

### 7.2 Profile page (`docs/mockups/profile.html`)

```
+----------------------------------------------+
|  Hi, Tia                       Sign out      |
|  420 points  of 1,000          [=====-----]  |
|  This quarter ends Jan 15, 2027.             |
|  Claims open Jan 9-15, 2027.                 |
|                                              |
|  Today: Searches 2/5 · Saves 1/5 · Share 0/1 |
|                                              |
|  Check in at an event   [ CODE ] [Check in]  |
|                                              |
|  Invite a friend                             |
|  magiccitynights.com/?ref=MCN-7KQ2  [Copy]   |
|                                              |
|  Recent                                      |
|  +50  Check-in: Christmas at Candle Cow Bar  |
|  +25  Shared a plan                          |
|  +10  Saved a spot                           |
|                                              |
|  Newsletter: subscribed (via Kit)            |
|  [Claim gift card] (disabled until window)   |
+----------------------------------------------+
```

### 7.3 Admin page (`docs/mockups/admin.html`)

A static page that asks for `ADMIN_TOKEN` once, keeps it in `sessionStorage` only, and calls the `/admin/*` routes. Don't link it from the site. Add `noindex`.

```
+----------------------------------------------+
| MCN Rewards admin           Quarter 2027-01  |
| [Members] [Award] [Check-in codes] [Claims]  |
|                                              |
| Members: 37   Points this quarter: 8,420     |
| Claims waiting: 1                            |
|                                              |
| Search email [__________]                    |
| tia@...      420  active  Kit: active  [>]   |
| marcus@...   980  active  Kit: none    [>]   |
|                                              |
| Award points                                 |
| Email  [__________]                          |
| Action [newsletter_open v]  Points [ 10 ]    |
| Note   [Opened Dec 4 newsletter]  (required) |
| [ Award ]                                    |
|                                              |
| Recent awards                 [Void] per row |
| [Export CSV for Google Sheets]               |
+----------------------------------------------+
```

---

## 8. Fraud and abuse controls

- **Caps everywhere.** Site actions keep v1 caps (65 a day max). New actions each have a per-day, per-event or per-quarter cap (1.4).
- **Duplicate-proof writes.** A `UNIQUE idem_key` on every ledger row means retries, double taps and Kit webhook retries can't double-pay.
- **Server decides points.** The client sends what happened (`action`, `ref`); the Worker looks up the point value. The client never sends a points number, except admin.
- **Rate limits already in the account Worker:** 20 logins per IP per 15 minutes, 5 failed logins per email per 15 minutes, 5 signups per IP per hour. Add a check-in limit, for example 10 attempts per member per hour (**PROPOSED**).
- **Check-in codes** expire, can be capped with `max_uses`, and pay once per member per event.
- **Referrals** (live): 25 to each side only when the referred person becomes a member (account signup with the link; device mode: the site's email signup form succeeds, checked against Kit at claim). Never on a click. Self-referral (same account or email) is blocked, the referrer must be active, one credit per new member ever (`idem_key`), signups per IP are already limited, and the referrer is paid for at most 5 a quarter (**HOUSTON DECISION**). Claims and referral bonuses are members only; Houston checks the member email against the Kit list at claim.
- **Manual payout review.** Every claim is `requested` until Houston approves it. Admin shows the member's full ledger. One claim per person per quarter (`UNIQUE (uid, quarter_id)`). Members can be put on `held`.
- **Verified email before payout** (1.6).
- **Append-only ledger.** Voids are flagged with a note, never deleted, so there's an audit trail.
- **Secrets** (`ADMIN_TOKEN`, `KIT_API_KEY`, `KIT_WEBHOOK_SECRET`) are stored only as Worker secrets, never in the repo or the site. The admin token is kept in the browser's `sessionStorage` only.

---

## 9. Open decisions for Houston

1. **Approve the storage choice:** D1 in the account Worker (recommended) vs. launching on KV first and moving later.
2. **Point values for the new actions:** referral is approved at 25 to each side and live (outside the 65-a-day max). Still PROPOSED: newsletter open 10, event check-in 50, and whether those count toward the 65-a-day max.
   - Referral follow-ups: confirm the 5-per-quarter referrer cap; whether to require a verified email before referral credit; how to treat deleted-and-recreated accounts; Kit shows success for an already-subscribed email too, so device-mode bonuses need the claim-time check; optionally add a Kit custom field (none exist today) to store the `ref`.
3. **Budget:** a cap on gift cards per quarter (for example "first N claims" or a total dollar amount) and what happens if more people qualify. The terms should say it before the Jan 9, 2027 window.
4. **Legal review:** have someone check the Rewards terms (eligibility such as age and US-only, the right to change or end the program, no cash value, how fraud is handled), and get tax advice on gift card payouts. This doc doesn't give legal or tax advice.
5. **How he buys and sends the Amazon gift cards** (manual purchase vs. a bulk or rewards service).
6. **Email verification:** the manual check at claim time (v1) vs. adding a transactional email sender later.
7. **Kit:** confirm the plan includes API access, create an API key, give the numeric form id, and decide on the "Rewards member" tag.
8. **Perk copy:** only claim "early access" or "ticket deals" once they actually exist.
9. **Check-ins:** which events get codes, and who shows the code at the door.

## 10. Houston's manual setup steps (when approved)

1. Cloudflare dashboard → D1 → create `mcn-points` (or run `npx wrangler d1 create mcn-points`), and paste the id into `workers/rewards/wrangler.toml`.
2. Apply `schema.sql` (command in 1.2).
3. In Kit → Settings → Developer, create an API key and run `npx wrangler secret put KIT_API_KEY`. Set the `KIT_FORM_ID` var.
4. Optional: create a Kit webhook endpoint pointing at `https://<worker>/hooks/kit` for the four subscriber events, and store its secret with `npx wrangler secret put KIT_WEBHOOK_SECRET`.
5. Deploy the Worker and set `ACCOUNTS_CONFIG.apiUrl` in the site. The site falls back to on-device Rewards until this is set.

---

*Sources were read Nov 30, 2026. Vendor limits change; re-check the linked pages before launch.*
