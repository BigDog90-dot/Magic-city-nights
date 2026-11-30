/* Magic City Rewards points engine (docs/points-system.md section 1.4). Every point is a ledger row keyed by the
   account uid, written with INSERT OR IGNORE on idem_key, so retries and double taps never double-pay.
   Balance = SUM(points) of non-voided rows for the quarter, so quarterly resets need no delete job. */
import { djb2, randomCode, sha256Hex, CODE_ABC } from "./util.js";

// Keep the live numbers in step with REWARDS_CONFIG in index.html. Override any of this with the REWARDS_RULES var (JSON).
export const DEFAULT_RULES = {
  goal: 1000,
  reward: "$50 Amazon gift card",
  points: { search: 5, save: 10, share: 25 },          // live in v1 (site actions)
  caps: { searchPerDay: 2, savePerDay: 3, sharePerDay: 1 },     // daily max 10 + 30 + 25 = 65
  searchMinChars: 3,
  // Referral bonus (approved by Houston): when a new member signs up with someone's referral link, BOTH get 25.
  // One credit per new account, ever. Referral points sit outside the 65-a-day site max. The referrer is paid for at most
  // referralsPerQuarter new members a quarter (the 5 comes from docs/points-system.md 1.4; HOUSTON DECISION, change here);
  // the new member always gets theirs.
  referral: { points: 25, referralsPerQuarter: 5 },
  // newsletter_open and event_checkin are PROPOSED, NOT APPROVED by Houston: suggested amounts in the admin page only,
  // manual/admin awards. referral here is only the admin page's suggestion for a manual fix; real referrals pay at signup.
  proposed: { newsletter_open: 10, event_checkin: 50, referral: 25 },
  // Member self check-in with a door code (POST /api/points/checkin). Off until Houston approves check-in points.
  checkinEnabled: false
};
export function rules(env) {
  try {
    if (env && env.REWARDS_RULES) {
      const r = JSON.parse(env.REWARDS_RULES), D = DEFAULT_RULES;
      return { ...D, ...r, points: { ...D.points, ...(r.points || {}) }, caps: { ...D.caps, ...(r.caps || {}) }, referral: { ...D.referral, ...(r.referral || {}) }, proposed: { ...D.proposed, ...(r.proposed || {}) } };
    }
  } catch (e) { /* bad JSON: defaults */ }
  return DEFAULT_RULES;
}
export function dayMax(R) { return R.points.search * R.caps.searchPerDay + R.points.save * R.caps.savePerDay + R.points.share * R.caps.sharePerDay; }

export const SITE_ACTIONS = ["search", "save", "share"];
export const ADMIN_ACTIONS = ["admin_adjust", "newsletter_open", "event_checkin", "referral", "share_post"];
export const ACTION_LABELS = {
  search: "Search", save: "Saved a spot", share: "Shared a plan", migration: "Moved from a device",
  admin_adjust: "Points adjustment", newsletter_open: "Opened the newsletter", event_checkin: "Event check-in",
  referral: "Referred a friend", referral_join: "Joined with a referral link", share_post: "Shared a Magic City Nights post"
};

/* ---------- dates and quarters (America/Chicago) ---------- */
export function localDate(d = new Date(), tz = "America/Chicago") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function daysBetween(a, b) { return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000); }
const QID_RE = /^\d{4}-\d{2}$/;
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Site pattern (REWARDS_CONFIG): quarters end on the 15th of Jan/Apr/Jul/Oct, id = "YYYY-MM" of the end month; claims open the 9th. */
export function quarterIdFor(day) {
  let [y, m, d] = day.split("-").map(Number);
  for (;;) { if ([1, 4, 7, 10].includes(m) && d <= 15) return y + "-" + String(m).padStart(2, "0"); m++; d = 1; if (m > 12) { m = 1; y++; } }
}
export function claimWindow(qid) { return { open: qid + "-09", close: qid + "-15" }; }
/** The site's quarter wins when it sends a sensible one (within a quarter of ours); otherwise ours. */
export function pickQuarter(sent, today) {
  const mine = quarterIdFor(today);
  if (typeof sent !== "string" || !QID_RE.test(sent)) return mine;
  const months = (q) => { const [y, m] = q.split("-").map(Number); return y * 12 + m; };
  return Math.abs(months(sent) - months(mine)) <= 3 ? sent : mine;
}
/** Stable per member per quarter, same format as v1 (MCN-XXXX-XXXX). */
export async function claimCodeFor(uid, quarter) {
  const h = await sha256Hex("claim:" + uid + ":" + quarter);
  let s = ""; for (let i = 0; i < 8; i++) s += CODE_ABC[parseInt(h.slice(i * 2, i * 2 + 2), 16) % CODE_ABC.length];
  return "MCN-" + s.slice(0, 4) + "-" + s.slice(4);
}
export function newReferralCode() { return "MCN-" + randomCode(4); }
export const REFERRAL_RE = /^MCN-[A-Z2-9]{4}$/;

/* ---------- members ---------- */
export async function ensureMember(ps, user, extra = {}) {
  let m = await ps.getMember(user.uid);
  if (m) return m;
  // A referral code the site already gave this device (and its owner may have shared) is kept if it's free.
  const wanted = typeof extra.referral_code === "string" && REFERRAL_RE.test(extra.referral_code) && !(await ps.getMemberByReferral(extra.referral_code)) ? extra.referral_code : "";
  for (let i = 0; i < 5 && !m; i++) {
    const code = i === 0 && wanted ? wanted : newReferralCode();
    if (await ps.getMemberByReferral(code)) continue;
    m = await ps.createMember({ uid: user.uid, email: user.email, first_name: extra.first_name, referral_code: code, referred_by: extra.referred_by, created_at: user.created });
  }
  return m;
}

function row(m, action, points, quarter, day, extra) {
  return { uid: m.uid, email: m.email, action, points, quarter_id: quarter, day, source: "site", ...extra };
}

/* ---------- referrals: 25 to the new member and 25 to the referrer, once per new account ---------- */
/** Called once, right after a new account is created with a referral code. Both rows are idempotent on the new uid. */
export async function creditReferral(ps, referrer, m, R, quarter, day) {
  const P = R.referral.points, out = { referee: 0, referrer: 0, reason: "" };
  if (!referrer || !m) return { ...out, reason: "no-referrer" };
  if (referrer.uid === m.uid || referrer.email === m.email) return { ...out, reason: "self" };
  if (referrer.status !== "active") return { ...out, reason: "referrer-not-active" };
  if (m.referred_by !== referrer.uid) return { ...out, reason: "not-referred" };
  const j = await ps.insert({ uid: m.uid, email: m.email, action: "referral_join", points: P, quarter_id: quarter, day, ref: referrer.referral_code, source: "referral", note: "joined with " + referrer.referral_code + " (" + referrer.email + ")", idem_key: "ref:new:" + m.uid, created_by: "system" });
  if (j.inserted) out.referee = P;
  const paid = (await ps.rows(referrer.uid, { quarter, action: "referral", limit: 1000 })).filter((r) => r.source === "referral" && !r.voided && r.points > 0).length;
  if (paid >= R.referral.referralsPerQuarter) return { ...out, reason: "referrer-quarter-cap" };
  const k = await ps.insert({ uid: referrer.uid, email: referrer.email, action: "referral", points: P, quarter_id: quarter, day, ref: m.uid, source: "referral", note: "referred " + m.email, idem_key: "ref:by:" + m.uid, created_by: "system" });
  if (k.inserted) out.referrer = P;
  return { ...out, reason: "credited" };
}
/** Referral totals for the sheet and profile: credited referrals ever, this quarter, and this quarter's referral points. */
export async function referralView(ps, m, quarter) {
  const all = (await ps.rows(m.uid, { action: "referral", limit: 1000 })).filter((r) => r.source === "referral" && !r.voided && r.points > 0);
  const mine = (await ps.rows(m.uid, { action: "referral_join", limit: 5 })).filter((r) => !r.voided && r.points > 0);
  const inQ = all.filter((r) => r.quarter_id === quarter);
  const joinQ = mine.filter((r) => r.quarter_id === quarter);
  return { code: m.referral_code, count: all.length, quarterCount: inQ.length, points: inQ.reduce((s, r) => s + r.points, 0) + joinQ.reduce((s, r) => s + r.points, 0), joinedWithReferral: mine.length > 0 };
}

/* ---------- site earning: search, save, share (same caps as the site) ---------- */
export function searchRef(q) { return "h:" + djb2(q); }
export async function earn(ps, m, events, R, quarter, day) {
  let gained = 0, maxed = false;
  if (m.status === "banned") return { gained, maxed };
  for (const ev of (events || []).slice(0, 25)) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.day && ev.day !== day) continue; // queued on an earlier day: that day's caps are gone, skip it
    const action = ev.action || ev.kind, ref = ev.ref !== undefined ? ev.ref : ev.arg;
    if (action === "search") {
      const q = String(ref || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 120);
      const h = q.startsWith("h:") ? q : searchRef(q);
      if (!q.startsWith("h:") && q.length < R.searchMinChars) continue;
      const idem = "search:" + m.uid + ":" + day + ":" + h;
      if (await ps.hasIdem(idem)) continue;
      if ((await ps.countDay(m.uid, day, "search")) >= R.caps.searchPerDay) { maxed = true; continue; }
      if ((await ps.insert(row(m, "search", R.points.search, quarter, day, { ref: h, idem_key: idem }))).inserted) gained += R.points.search;
    } else if (action === "save") {
      const ids = (Array.isArray(ref) ? ref : [ref]).filter((x) => typeof x === "string" && x && x.length <= 120).slice(0, 20);
      for (const id of ids) {
        const idem = "save:" + m.uid + ":" + quarter + ":" + id;
        if (await ps.hasIdem(idem)) continue;
        if ((await ps.countDay(m.uid, day, "save")) >= R.caps.savePerDay) { maxed = true; break; }
        if ((await ps.insert(row(m, "save", R.points.save, quarter, day, { ref: id, idem_key: idem }))).inserted) gained += R.points.save;
      }
    } else if (action === "share") {
      const k = String(ref || "").slice(0, 40);
      if (!k) continue;
      const idem = "share:" + m.uid + ":" + day + ":" + k;
      if (await ps.hasIdem(idem)) continue;
      if ((await ps.countDay(m.uid, day, "share")) >= R.caps.sharePerDay) { maxed = true; continue; }
      if ((await ps.insert(row(m, "share", R.points.share, quarter, day, { ref: k, idem_key: idem }))).inserted) gained += R.points.share;
    }
    // Anything else (newsletter_open, event_checkin, referral, share_post, admin_adjust...) can't be earned from the site.
  }
  return { gained, maxed };
}

/**
 * One-time move of a device's on-device (v1) points into the account (POST /api/points/migrate).
 * - Once per device: idem_key "dev:<device claim code>".
 * - Only the current quarter's points move (older quarters reset; no banking).
 * - Today's device activity becomes normal search/save/share rows, held to today's caps together with the account's.
 * - Earlier days can't be checked one by one, so they come in as one "migration" row, capped at the daily max x days
 *   since the device started. A spot already saved on the account doesn't pay twice.
 */
export async function migrateDevice(ps, m, local, R, quarter, day) {
  if (!local || typeof local !== "object" || local.v !== 1 || typeof local.points !== "number") return { imported: 0, reason: "no-local" };
  if (local.acct) return { imported: 0, reason: "already-account" };
  const code = typeof local.code === "string" && /^MCN-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(local.code) ? local.code : "";
  if (!code) return { imported: 0, reason: "no-device-code" };
  const devKey = "dev:" + code;
  if (await ps.hasIdem(devKey)) return { imported: 0, reason: "already-moved" };
  if (local.quarterId !== quarter) return { imported: 0, reason: "old-quarter" };
  const P = R.points;
  const strs = (a, n) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x).map((x) => x.slice(0, 120)).slice(0, n) : []);
  const isToday = local.day === day;
  const lq = isToday ? strs(local.searchQs, 50) : [], lk = isToday ? strs(local.shareKeys, 50) : [];
  const lsN = isToday ? Math.max(0, Math.min(Number(local.saveN) || 0, 50)) : 0;
  // The site gives a referred newcomer 25 on the device when they join the email list from a referral link. If this
  // account already got its referral bonus at signup, that device bonus doesn't move in a second time.
  const devRef = Math.max(0, Math.min(Number(local.refBonus) || 0, R.referral.points));
  const total = Math.max(0, Math.floor(local.points) - (devRef && (await ps.hasIdem("ref:new:" + m.uid)) ? devRef : 0));
  const localToday = lq.length * P.search + lsN * P.save + lk.length * P.share;
  const started = DAY_RE.test(local.started || "") ? local.started : day;
  const earlier = Math.min(Math.max(0, total - localToday), Math.max(0, daysBetween(started, day)) * dayMax(R));
  const mig = { source: "migration" };
  let imported = 0;
  // today's searches and shares, through the normal caps
  for (const q of lq) {
    const h = q.startsWith("h:") ? q : searchRef(q.toLowerCase().replace(/\s+/g, " ").trim());
    const idem = "search:" + m.uid + ":" + day + ":" + h;
    if (await ps.hasIdem(idem) || (await ps.countDay(m.uid, day, "search")) >= R.caps.searchPerDay) continue;
    if ((await ps.insert(row(m, "search", P.search, quarter, day, { ...mig, ref: h, idem_key: idem }))).inserted) imported += P.search;
  }
  for (const k of lk) {
    const idem = "share:" + m.uid + ":" + day + ":" + k.slice(0, 40);
    if (await ps.hasIdem(idem) || (await ps.countDay(m.uid, day, "share")) >= R.caps.sharePerDay) continue;
    if ((await ps.insert(row(m, "share", P.share, quarter, day, { ...mig, ref: k.slice(0, 40), idem_key: idem }))).inserted) imported += P.share;
  }
  // spots: up to today's device save count pay today (within the cap); the rest are recorded at 0 points so they
  // can't earn again this quarter (their points are in the earlier-days row). Spots already on the account count once.
  let todayRoom = Math.max(0, Math.min(lsN, R.caps.savePerDay - (await ps.countDay(m.uid, day, "save")))), dupes = 0;
  for (const id of strs(local.saved, 500).reverse()) { // newest first
    const idem = "save:" + m.uid + ":" + quarter + ":" + id;
    if (await ps.hasIdem(idem)) { dupes++; continue; }
    const pay = todayRoom > 0 ? P.save : 0;
    if ((await ps.insert(row(m, "save", pay, quarter, pay ? day : started, { ...mig, ref: id, idem_key: idem, note: pay ? null : "moved from a device; points in the device row" }))).inserted && pay) { imported += pay; todayRoom--; }
  }
  const lump = Math.max(0, Math.min(total - imported, earlier) - dupes * P.save);
  await ps.insert(row(m, "migration", lump, quarter, day, { ...mig, ref: code, idem_key: devKey, note: "device points from earlier days (started " + started + ")" }));
  return { imported: imported + lump, reason: "moved" };
}

/* ---------- admin awards ---------- */
export const AWARD_MAX = 1000;
export function validateAward(b) {
  if (!b || typeof b !== "object") return "Missing award";
  if (!ADMIN_ACTIONS.includes(b.action)) return "action must be one of: " + ADMIN_ACTIONS.join(", ");
  const p = Number(b.points);
  if (!Number.isInteger(p) || p === 0 || Math.abs(p) > AWARD_MAX) return "points must be a whole number from -" + AWARD_MAX + " to " + AWARD_MAX + ", not 0";
  if (p < 0 && b.action !== "admin_adjust") return "Only admin_adjust can deduct points";
  const n = String(b.note || "").trim();
  if (n.length < 3 || n.length > 200) return "note is required (3 to 200 characters)";
  if (b.idem && !/^[A-Za-z0-9-]{8,64}$/.test(String(b.idem))) return "Bad idem";
  return "";
}
/** Deductions stop at a 0 balance. Returns { inserted, id, applied }. */
export async function award(ps, m, b, quarter, day) {
  let pts = Number(b.points);
  if (pts < 0) pts = Math.max(pts, -(await ps.balance(m.uid, quarter)));
  const idem = "admin:" + (b.idem || crypto.randomUUID());
  if (pts === 0) return { inserted: false, id: null, applied: 0, reason: "balance-already-0" };
  const r = await ps.insert({ uid: m.uid, email: m.email, action: b.action, points: pts, quarter_id: quarter, day, ref: b.ref ? String(b.ref).slice(0, 120) : null, source: "admin", note: String(b.note).trim().slice(0, 200), idem_key: idem, created_by: "admin" });
  return { ...r, applied: r.inserted ? pts : 0 };
}

/* ---------- views ---------- */
export function publicRow(r) {
  return { id: r.id, action: r.action, points: r.points, day: r.day, label: ACTION_LABELS[r.action] || r.action, source: r.source, voided: !!r.voided, created_at: r.created_at };
}
// Admin notes stay admin-only; members see the action's label.
/** Everything the profile page and the site's header pill need (GET /api/points/me). */
export async function memberView(ps, m, R, quarter, day) {
  const [balance, recent, todayRows, qRows, claim] = await Promise.all([
    ps.balance(m.uid, quarter), ps.rows(m.uid, { quarter, limit: 30 }), ps.rows(m.uid, { day, limit: 100 }),
    ps.rows(m.uid, { quarter, action: "save", limit: 1000 }), ps.getRedemption(m.uid, quarter)
  ]);
  const live = todayRows.filter((r) => !r.voided && r.points > 0);
  const cnt = (a) => live.filter((r) => r.action === a).length;
  const code = await claimCodeFor(m.uid, quarter);
  const referral = { ...(await referralView(ps, m, quarter)), points_each: R.referral.points, perQuarter: R.referral.referralsPerQuarter };
  return {
    uid: m.uid, email: m.email, first_name: m.first_name || null, quarterId: quarter, balance, goal: R.goal, dayMax: dayMax(R),
    today: { search: cnt("search"), save: cnt("save"), share: cnt("share") },
    recent: recent.filter((r) => r.points !== 0).slice(0, 20).map(publicRow), referral_code: m.referral_code, kit_state: m.kit_state || null,
    email_verified: !!m.email_verified, status: m.status, claim_code: code,
    claim: claim ? { status: claim.status, created_at: claim.created_at } : null, referral,
    // Same shape as the site's on-device state (mcn-rewards-v1), so the site can keep a synced copy.
    rewards: {
      v: 1, quarterId: quarter, points: balance, code, started: String(m.created_at || "").slice(0, 10) || day, day,
      searchQs: live.filter((r) => r.action === "search").map((r) => r.ref), saveN: cnt("save"),
      shareKeys: live.filter((r) => r.action === "share").map((r) => r.ref), saved: qRows.map((r) => r.ref).filter(Boolean),
      log: recent.filter((r) => !r.voided && r.points !== 0).map((r) => ({ t: r.created_at, a: r.action, p: r.points, l: ACTION_LABELS[r.action] || r.action })),
      claimStarted: claim ? String(claim.created_at).slice(0, 10) : "", referral
    }
  };
}

/* ---------- claims and check-ins ---------- */
export async function claim(ps, m, R, quarter, day) {
  const w = claimWindow(quarter);
  if (day < w.open || day > w.close) return { error: "Claiming for this quarter is open " + w.open + " through " + w.close + ".", status: 409 };
  if (m.status !== "active") return { error: "This account is on hold. Email magiccitynightsbhm@gmail.com.", status: 403 };
  const bal = await ps.balance(m.uid, quarter);
  if (bal < R.goal) return { error: "You need " + (R.goal - bal) + " more points to claim.", status: 409 };
  if (!m.email_verified) return { error: "We need to confirm your email first. Send the claim email from the site and we\u2019ll reply to verify it.", status: 409, needsVerification: true };
  const r = await ps.createRedemption({ uid: m.uid, email: m.email, quarter_id: quarter, points: bal, reward: R.reward, claim_code: await claimCodeFor(m.uid, quarter) });
  return { claim: r.claim, created: r.inserted };
}
export async function checkin(ps, m, R, rawCode, quarter, day, nowIso = new Date().toISOString()) {
  if (!R.checkinEnabled) return { error: "Event check-ins aren\u2019t on yet.", status: 403 };
  const code = String(rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const c = code && (await ps.getCode(code));
  if (!c) return { error: "That code doesn\u2019t match an event.", status: 404 };
  if (nowIso < c.valid_from || nowIso > c.valid_until) return { error: "That code isn\u2019t active right now.", status: 409 };
  if (c.max_uses != null && c.uses >= c.max_uses) return { error: "That code has been used up.", status: 409 };
  const r = await ps.insert({ uid: m.uid, email: m.email, action: "event_checkin", points: c.points, quarter_id: quarter, day, ref: c.event_id, source: "checkin", idem_key: "checkin:" + m.uid + ":" + c.event_id });
  if (!r.inserted) return { error: "You already checked in to this event.", status: 409 };
  await ps.useCode(code);
  return { gained: c.points, event_label: c.label || c.event_id };
}
