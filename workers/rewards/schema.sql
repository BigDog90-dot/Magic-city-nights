-- Magic City Rewards points store (Cloudflare D1, database mcn-points, binding POINTS).
-- Copied from docs/points-system.md section 1.2. Apply with:
--   npx wrangler d1 execute mcn-points --remote --file=schema.sql
-- (use --local instead of --remote for `npx wrangler dev`). Safe to run again: every statement is IF NOT EXISTS.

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
