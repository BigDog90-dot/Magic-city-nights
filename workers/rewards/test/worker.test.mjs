// Run with: npm test  (= node --test test/*.test.mjs; Node 22.5+ for node:sqlite; no dependencies)
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { hashPassword, verifyPassword, validateCredentials, PBKDF2_DEFAULT, LIMITS } from "../src/util.js";
import { quarterIdFor, pickQuarter, validateAward, DEFAULT_RULES, ADMIN_ACTIONS, localDate, migrateDevice, earn, ensureMember, claimCodeFor, creditReferral, rules } from "../src/points.js";
import { D1PointsStore, KVPointsStore } from "../src/points-store.js";
import { makeD1 } from "./d1-shim.mjs";

class MemoryKV {
  constructor() { this.map = new Map(); this.ttls = new Map(); this.writes = 0; }
  async get(k) { return this.map.has(k) ? this.map.get(k) : null; }
  async put(k, v, opts = {}) { this.writes++; this.map.set(k, String(v)); if (opts.expirationTtl) this.ttls.set(k, opts.expirationTtl); }
  async delete(k) { this.map.delete(k); this.ttls.delete(k); }
}
const SITE = "https://magiccitynights.com", ADMIN = "a-very-long-admin-token";
const TODAY = localDate(), Q = quarterIdFor(TODAY);
const STORES = { d1: () => ({ POINTS: makeD1() }), kv: () => ({}) };
function mkEnv(kind, extra = {}) { return { ACCOUNTS: new MemoryKV(), TIMEZONE: "America/Chicago", ALLOWED_ORIGINS: "", REWARDS_RULES: "", ADMIN_TOKEN: ADMIN, ...STORES[kind](), ...extra }; }
function req(method, path, body, { token, origin = SITE, ip = "1.2.3.4" } = {}) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": ip };
  if (origin) headers.Origin = origin;
  if (token) headers.Authorization = "Bearer " + token;
  return new Request("https://mcn-rewards.example.workers.dev" + path, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
}
async function call(env, ...a) { const r = await worker.fetch(req(...a), env); const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = text; } return { status: r.status, headers: r.headers, body }; }
const A = { token: ADMIN };
async function signup(env, email, extra = {}) { const r = await call(env, "POST", "/api/accounts/signup", { email, password: "password1", quarterId: Q, ...extra }, { ip: "10.0.0." + Math.floor(Math.random() * 250) }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body; }

/* ---------- store-independent ---------- */
test("PBKDF2: salted, 100k iterations by default, verifies only the right password; PBKDF2_ITERATIONS var honored", async () => {
  const a = await hashPassword("correct horse"), b = await hashPassword("correct horse");
  assert.equal(a.iter, PBKDF2_DEFAULT);
  assert.notEqual(a.salt, b.salt);
  assert.equal(await verifyPassword("correct horse", a), true);
  assert.equal(await verifyPassword("correct horsf", a), false);
  const env = mkEnv("kv", { PBKDF2_ITERATIONS: "50000" });
  await signup(env, "iter@example.com");
  assert.equal(JSON.parse(await env.ACCOUNTS.get("user:iter@example.com")).iter, 50000);
});
test("credential validation", () => {
  assert.match(validateCredentials("nope", "longenough"), /valid email/);
  assert.match(validateCredentials("a@b.co", "short"), /at least 8/);
  assert.equal(validateCredentials(" A@B.co ", "longenough"), "");
});
test("quarters follow the site (end on the 15th of Jan/Apr/Jul/Oct); a far-off quarter from the site is ignored", () => {
  assert.equal(quarterIdFor("2026-11-30"), "2027-01");
  assert.equal(quarterIdFor("2027-01-15"), "2027-01");
  assert.equal(quarterIdFor("2027-01-16"), "2027-04");
  assert.equal(quarterIdFor("2027-10-16"), "2028-01");
  assert.equal(pickQuarter("2027-01", "2026-12-01"), "2027-01");
  assert.equal(pickQuarter("2031-01", "2026-12-01"), "2027-01");
  assert.equal(pickQuarter("garbage", "2026-12-01"), "2027-01");
});
test("award validation: admin actions only, proposed values marked, negative only for admin_adjust, note required", () => {
  assert.deepEqual(ADMIN_ACTIONS, ["admin_adjust", "newsletter_open", "event_checkin", "referral", "share_post"]);
  assert.deepEqual(DEFAULT_RULES.proposed, { newsletter_open: 10, event_checkin: 50, referral: 25 });
  assert.deepEqual(DEFAULT_RULES.referral, { points: 25, referralsPerQuarter: 5 });
  assert.equal(DEFAULT_RULES.checkinEnabled, false);
  assert.match(validateAward({ action: "search", points: 5, note: "nope" }), /action must be/);
  assert.match(validateAward({ action: "referral", points: -5, note: "friend" }), /Only admin_adjust/);
  assert.match(validateAward({ action: "referral", points: 2.5, note: "friend" }), /points/);
  assert.match(validateAward({ action: "referral", points: 100, note: "" }), /note/);
  assert.equal(validateAward({ action: "admin_adjust", points: -50, note: "duplicate" }), "");
});
test("CORS: magiccitynights.com (+ ALLOWED_ORIGINS) only; other sites refused", async () => {
  const env = mkEnv("kv", { ALLOWED_ORIGINS: "http://127.0.0.1:8793" });
  const pre = await worker.fetch(new Request("https://w.dev/api/accounts/login", { method: "OPTIONS", headers: { Origin: SITE } }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), SITE);
  assert.equal((await call(env, "GET", "/health", undefined, { origin: "https://www.magiccitynights.com" })).headers.get("Access-Control-Allow-Origin"), "https://www.magiccitynights.com");
  assert.equal((await call(env, "GET", "/health", undefined, { origin: "http://127.0.0.1:8793" })).headers.get("Access-Control-Allow-Origin"), "http://127.0.0.1:8793");
  const evil = await call(env, "POST", "/api/accounts/login", { email: "w@example.com", password: "password1" }, { origin: "https://evil.example" });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("Access-Control-Allow-Origin"), null);
});
test("login rate limits: 5 wrong passwords per email, 20 tries per IP, 5 signups per IP", async () => {
  const env = mkEnv("kv");
  await signup(env, "rl@example.com");
  for (let i = 0; i < LIMITS.loginFailPerEmail; i++) assert.equal((await call(env, "POST", "/api/accounts/login", { email: "rl@example.com", password: "wrong" + i }, { ip: "9.9.9." + i })).status, 401);
  const r = await call(env, "POST", "/api/accounts/login", { email: "rl@example.com", password: "password1" }, { ip: "8.8.8.8" });
  assert.equal(r.status, 429);
  assert.ok(r.headers.get("Retry-After"));
  let last; for (let i = 0; i <= LIMITS.loginPerIp; i++) last = await call(env, "POST", "/api/accounts/login", { email: "u" + i + "@example.com", password: "whatever1" }, { ip: "5.5.5.5" });
  assert.equal(last.status, 429);
  for (let i = 0; i < LIMITS.signupPerIp; i++) assert.equal((await call(env, "POST", "/api/accounts/signup", { email: "n" + i + "@example.com", password: "password1" }, { ip: "6.6.6.6" })).status, 201);
  assert.equal((await call(env, "POST", "/api/accounts/signup", { email: "over@example.com", password: "password1" }, { ip: "6.6.6.6" })).status, 429);
});

/* ---------- every points behavior, on both stores ---------- */
for (const kind of Object.keys(STORES)) describe("points store: " + kind, () => {
  test("signup -> /api/points/me -> logout -> login; password and raw token never stored; member row created", async () => {
    const env = mkEnv(kind);
    const s = await signup(env, "Fan@Example.com");
    assert.equal(s.email, "fan@example.com");
    assert.equal(s.member.balance, 0);
    assert.equal(s.member.email_verified, false);
    assert.match(s.member.referral_code, /^MCN-[A-Z2-9]{4}$/);
    assert.equal(s.rewards.quarterId, Q);
    const stored = JSON.parse(await env.ACCOUNTS.get("user:fan@example.com"));
    assert.ok(stored.hash && stored.salt && !JSON.stringify(stored).includes("password1"));
    assert.ok([...env.ACCOUNTS.map.keys()].every((k) => !k.includes(s.token)));
    assert.equal((await call(env, "POST", "/api/accounts/signup", { email: "fan@example.com", password: "password1" })).status, 409);
    const me = await call(env, "GET", "/api/points/me?quarter=" + Q, undefined, { token: s.token });
    assert.equal(me.status, 200);
    for (const k of ["uid", "email", "quarterId", "balance", "goal", "dayMax", "today", "recent", "referral_code", "kit_state", "email_verified", "claim"]) assert.ok(k in me.body, k);
    assert.equal(me.body.dayMax, 65);
    for (const alias of ["/api/accounts/me", "/api/rewards"]) assert.equal((await call(env, "GET", alias, undefined, { token: s.token })).status, 200);
    assert.equal((await call(env, "POST", "/api/accounts/logout", undefined, { token: s.token })).status, 200);
    assert.equal((await call(env, "GET", "/api/points/me", undefined, { token: s.token })).status, 401);
    const bad = await call(env, "POST", "/api/accounts/login", { email: "fan@example.com", password: "wrongpass1" });
    const ghost = await call(env, "POST", "/api/accounts/login", { email: "ghost@example.com", password: "wrongpass1" });
    assert.equal(bad.status, 401); assert.equal(bad.body.error, ghost.body.error);
    const ok = await call(env, "POST", "/api/accounts/login", { email: " FAN@example.com", password: "password1" });
    assert.equal(ok.status, 200); assert.ok(ok.body.token);
  });

  test("site earning: same caps as the site (2 searches, 3 saves, 1 share = 65/day), idempotent, other actions refused", async () => {
    const env = mkEnv(kind), s = await signup(env, "earn@example.com"), T = { token: s.token };
    const ev = (action, ref) => ({ action, ref, day: TODAY });
    let r = await call(env, "POST", "/api/points/earn", { quarterId: Q, events: ["jazz", "Jazz ", "tacos", "wine bar", "comedy", "rooftop", "karaoke", "ab"].map((q) => ev("search", q)) }, T);
    assert.equal(r.body.gained, 10); assert.equal(r.body.maxed, true);
    r = await call(env, "POST", "/api/rewards/earn", { quarterId: Q, events: [{ kind: "save", arg: ["a", "b", "c"] }, ev("save", ["a"]), ev("save", ["d", "e", "f", "g"])] }, T);
    assert.equal(r.body.gained, 30); assert.equal(r.body.maxed, true);
    r = await call(env, "POST", "/api/points/earn", { quarterId: Q, events: [ev("share", "k1"), ev("share", "k1"), ev("share", "k2"), ev("referral", "x"), ev("newsletter_open", "x"), ev("event_checkin", "x"), ev("admin_adjust", 500), ev("search", "museum")] }, T);
    assert.equal(r.body.gained, 25); assert.equal(r.body.balance, 65);
    assert.equal((await call(env, "POST", "/api/points/earn", { quarterId: Q, events: [{ action: "share", ref: "zz", day: "2000-01-01" }] }, T)).body.gained, 0, "queued on another day: skipped");
    const me = (await call(env, "GET", "/api/points/me", undefined, T)).body;
    assert.deepEqual(me.today, { search: 2, save: 3, share: 1 });
    assert.equal(me.rewards.searchQs.length, 2); assert.ok(me.rewards.searchQs.every((x) => x.startsWith("h:")), "search text stored as a hash");
    assert.equal(me.rewards.saved.length, 3);
    assert.equal(me.rewards.points, 65);
    assert.equal(me.rewards.code, await claimCodeFor(me.uid, Q));
  });

  test("first sign-in migration: device points move once, today's held to caps, earlier days bounded, dupe spots once", async () => {
    const env = mkEnv(kind), s = await signup(env, "mig@example.com"), T = { token: s.token };
    await call(env, "POST", "/api/points/earn", { quarterId: Q, events: [{ action: "search", ref: "jazz" }, { action: "search", ref: "tacos" }, { action: "search", ref: "wine" }, { action: "share", ref: "k1" }, { action: "save", ref: ["spot-1"] }] }, T);
    // account today: 10 (jazz, tacos; wine is over the 2-search cap) + 25 + 10 = 45
    const started = localDate(new Date(Date.now() - 2 * 86400000));
    const local = { v: 1, quarterId: Q, points: 240, code: "MCN-ABCD-EFGH", started, day: TODAY, searchQs: ["jazz", "blues", "brunch", "pizza"], saveN: 2, shareKeys: ["k9"], saved: ["spot-1", "spot-2", "spot-3"], log: [] };
    const r = await call(env, "POST", "/api/points/migrate", { quarterId: Q, local }, T);
    // today: searches room 0, share room 0, saves: room 2 (cap 3 - 1), spot-3 & spot-2 (newest first) pay +20, spot-1 dupe.
    // earlier = 240 - 65 = 175, held to 2 days x 65 = 130, minus dupe 10 = 120. Total 140.
    assert.equal(r.body.imported, 140, JSON.stringify(r.body));
    assert.equal(r.body.balance, 185);
    const again = await call(env, "POST", "/api/rewards/sync", { quarterId: Q, local }, T);
    assert.equal(again.body.imported, 0); assert.equal(again.body.reason, "already-moved");
    assert.equal((await call(env, "POST", "/api/points/migrate", { quarterId: Q, local: { ...local, code: "MCN-ZZZZ-ZZZZ", acct: "x" } }, T)).body.reason, "already-account");
    assert.equal((await call(env, "POST", "/api/points/migrate", { quarterId: Q, local: { ...local, code: "MCN-YYYY-YYYY", quarterId: "2026-10" } }, T)).body.reason, "old-quarter");
    const me = (await call(env, "GET", "/api/points/me", undefined, T)).body;
    assert.deepEqual(me.today, { search: 2, save: 3, share: 1 });
    // inflated device: capped at daily max x days
    const s2 = await signup(env, "mig2@example.com");
    const big = await call(env, "POST", "/api/points/migrate", { quarterId: Q, local: { v: 1, quarterId: Q, points: 99999, code: "MCN-AAAA-BBBB", started, day: "2000-01-01", searchQs: [], saveN: 0, shareKeys: [], saved: [] } }, { token: s2.token });
    assert.equal(big.body.imported, 130);
  });

  test("admin: members list, member lookup with ledger, award (proposed actions), deduct floors at 0, void, verify, status; double tap ignored", async () => {
    const env = mkEnv(kind), s = await signup(env, "vip@example.com");
    await signup(env, "other@example.com");
    assert.equal((await call(env, "GET", "/admin/points/member?email=vip@example.com")).status, 401);
    assert.equal((await call(env, "GET", "/admin/points/member?email=vip@example.com", undefined, { token: s.token })).status, 401, "a member token is not admin");
    assert.equal((await call(env, "GET", "/admin/points/member?email=nobody@example.com", undefined, A)).status, 404);
    const a1 = await call(env, "POST", "/admin/points/award", { email: "VIP@example.com", action: "event_checkin", points: 50, ref: "candle-cow-xmas", note: "Checked in at Candle Cow Bar", idem: "11111111-aaaa" }, A);
    assert.equal(a1.status, 200); assert.equal(a1.body.applied, 50);
    const dup = await call(env, "POST", "/admin/points/award", { email: "vip@example.com", action: "event_checkin", points: 50, note: "Checked in at Candle Cow Bar", idem: "11111111-aaaa" }, A);
    assert.equal(dup.body.applied, 0); assert.equal(dup.body.duplicate, true); assert.equal(dup.body.balance, 50);
    assert.equal((await call(env, "POST", "/admin/points/award", { email: "vip@example.com", action: "referral", points: 100, note: "Referred other@" }, A)).body.balance, 150);
    const d = await call(env, "POST", "/admin/points/award", { email: "vip@example.com", action: "admin_adjust", points: -500, note: "Testing a big deduction" }, A);
    assert.equal(d.body.applied, -150); assert.equal(d.body.balance, 0);
    assert.equal((await call(env, "POST", "/admin/points/award", { email: "vip@example.com", action: "share_post", points: -5, note: "nope" }, A)).status, 400);
    let look = await call(env, "GET", "/admin/points/member?email=vip@example.com", undefined, A);
    assert.equal(look.body.ledger.length, 3);
    assert.deepEqual(look.body.ledger.map((r) => [r.action, r.points, r.source, r.created_by]), [["admin_adjust", -150, "admin", "admin"], ["referral", 100, "admin", "admin"], ["event_checkin", 50, "admin", "admin"]]);
    assert.equal(look.body.ledger[2].note, "Checked in at Candle Cow Bar");
    assert.equal(look.body.member.email_verified, false, "admin sees the email isn't verified");
    assert.deepEqual(look.body.proposed, DEFAULT_RULES.proposed);
    // void the deduction: rows are never deleted
    const v = await call(env, "POST", "/admin/points/void", { ledger_id: look.body.ledger[0].id, note: "Deducted by mistake" }, A);
    assert.equal(v.body.balance, 150); assert.equal(v.body.row.voided, 1);
    look = await call(env, "GET", "/admin/points/member?email=vip@example.com", undefined, A);
    assert.equal(look.body.ledger.length, 3);
    // member sees it in their history
    const me = (await call(env, "GET", "/api/points/me", undefined, { token: s.token })).body;
    assert.equal(me.balance, 150);
    assert.equal(me.recent[0].voided, true);
    assert.equal(me.recent[2].label, "Event check-in");
    // list sorted by balance
    const list = await call(env, "GET", "/admin/points/members?q=example.com", undefined, A);
    assert.deepEqual(list.body.members.map((m) => [m.email, m.balance]), [["vip@example.com", 150], ["other@example.com", 0]]);
    assert.equal((await call(env, "POST", "/admin/points/verify", { email: "vip@example.com", verified: true }, A)).body.member.email_verified, 1);
    assert.equal((await call(env, "POST", "/admin/points/status", { email: "vip@example.com", status: "held" }, A)).body.member.status, "held");
    assert.equal((await call(env, "POST", "/admin/points/status", { email: "vip@example.com", status: "nope" }, A)).status, 400);
    const csv = await call(env, "GET", "/admin/export.csv?quarter=" + Q, undefined, A);
    assert.match(csv.headers.get("Content-Type"), /text\/csv/);
    assert.equal(csv.body.trim().split("\r\n").length, 4);
  });

  test("claims: only in the window, at the goal, verified email, once per quarter", async () => {
    const env = mkEnv(kind), s = await signup(env, "claim@example.com"), T = { token: s.token };
    const m = await (kind === "d1" ? new D1PointsStore(env.POINTS) : new KVPointsStore(env.ACCOUNTS)).getMemberByEmail("claim@example.com");
    const { claim } = await import("../src/points.js");
    const ps = kind === "d1" ? new D1PointsStore(env.POINTS) : new KVPointsStore(env.ACCOUNTS);
    assert.match((await claim(ps, m, DEFAULT_RULES, "2027-01", "2026-12-20")).error, /open 2027-01-09/);
    assert.match((await claim(ps, m, DEFAULT_RULES, "2027-01", "2027-01-10")).error, /1000 more points/);
    await call(env, "POST", "/admin/points/award", { email: "claim@example.com", action: "admin_adjust", points: 1000, note: "test balance", quarterId: "2027-01" }, A);
    const nv = await claim(ps, m, DEFAULT_RULES, "2027-01", "2027-01-10");
    assert.equal(nv.needsVerification, true);
    const mv = { ...m, email_verified: 1 };
    const c1 = await claim(ps, mv, DEFAULT_RULES, "2027-01", "2027-01-10");
    assert.equal(c1.created, true); assert.equal(c1.claim.status, "requested"); assert.equal(c1.claim.reward, "$50 Amazon gift card");
    assert.equal((await claim(ps, mv, DEFAULT_RULES, "2027-01", "2027-01-11")).created, false, "one claim per quarter");
    const red = await call(env, "GET", "/admin/redemptions?status=requested", undefined, A);
    assert.equal(red.body.redemptions.length, 1);
    const up = await call(env, "POST", "/admin/redemptions/update", { id: red.body.redemptions[0].id, status: "sent", admin_note: "Card sent" }, A);
    assert.equal(up.body.redemption.status, "sent");
    assert.equal((await call(env, "POST", "/api/points/claim", { quarterId: Q }, T)).body.ok, false);
  });

  test("check-in codes: off by default (PROPOSED); when on, window + one per member per event", async () => {
    const env = mkEnv(kind), s = await signup(env, "door@example.com"), T = { token: s.token };
    const c = await call(env, "POST", "/admin/checkin-codes", { event_id: "candle-cow-xmas", label: "Christmas at Candle Cow Bar", points: 50, valid_from: new Date(Date.now() - 3600e3).toISOString(), valid_until: new Date(Date.now() + 3600e3).toISOString(), max_uses: 2 }, A);
    assert.equal(c.status, 201); assert.match(c.body.code, /^[A-Z2-9]{6}$/);
    assert.equal((await call(env, "POST", "/api/points/checkin", { code: c.body.code }, T)).status, 403, "off until Houston approves");
    const on = { ...env, REWARDS_RULES: JSON.stringify({ checkinEnabled: true }) };
    const r1 = await call(on, "POST", "/api/points/checkin", { code: c.body.code.toLowerCase() }, T);
    assert.equal(r1.body.gained, 50, JSON.stringify(r1.body));
    assert.equal((await call(on, "POST", "/api/points/checkin", { code: c.body.code }, T)).status, 409);
    assert.equal((await call(on, "POST", "/api/points/checkin", { code: "NOPE22" }, T)).status, 404);
    assert.equal((await call(env, "GET", "/admin/checkin-codes?active=1", undefined, A)).body.codes[0].uses, 1);
  });

  test("referrals: 25 to both at signup with a link, once per new account, active referrer only, 5 paid a quarter, outside the daily caps", async () => {
    const env = mkEnv(kind), a = await signup(env, "host@example.com"), code = a.member.referral_code;
    assert.equal(a.referral.gained, 0); assert.equal(a.referral.reason, "none");
    const b = await signup(env, "friend@example.com", { ref: code.toLowerCase() + " " });
    assert.equal(b.referral.gained, 25); assert.equal(b.referral.referrer_credited, true); assert.equal(b.member.balance, 25);
    assert.equal(b.member.referral.joinedWithReferral, true); assert.equal(b.member.referral.points, 25); assert.equal(b.rewards.referral.count, 0);
    let me = (await call(env, "GET", "/api/points/me?quarter=" + Q, undefined, { token: a.token })).body;
    assert.equal(me.balance, 25); assert.deepEqual([me.referral.count, me.referral.quarterCount, me.referral.points, me.referral.code], [1, 1, 25, code]);
    assert.deepEqual(me.rewards.referral, me.referral, "the site's synced copy carries the referral totals");
    assert.ok(me.recent.some((r) => r.action === "referral" && r.label === "Referred a friend" && !("note" in r) && !("ref" in r)), "member view hides who was referred");
    // once per new account: running the credit again pays nothing
    const ps = new (kind === "d1" ? D1PointsStore : KVPointsStore)(kind === "d1" ? env.POINTS : env.ACCOUNTS);
    const am = await ps.getMemberByEmail("host@example.com"), bm = await ps.getMemberByEmail("friend@example.com");
    assert.deepEqual(await creditReferral(ps, am, bm, rules(env), Q, TODAY), { referee: 0, referrer: 0, reason: "credited" });
    assert.equal((await creditReferral(ps, am, am, rules(env), Q, TODAY)).reason, "self");
    assert.equal(await ps.balance(am.uid, Q), 25); assert.equal(await ps.balance(bm.uid, Q), 25);
    // unknown code and a held referrer: nobody is paid
    const u = await signup(env, "nocode@example.com", { ref: "MCN-ZZZZ" }); assert.equal(u.referral.gained, 0); assert.equal(u.referral.reason, "unknown-code");
    await call(env, "POST", "/admin/points/status", { email: "host@example.com", status: "held" }, A);
    const h = await signup(env, "late@example.com", { ref: code }); assert.equal(h.referral.gained, 0); assert.equal(h.referral.reason, "referrer-not-active"); assert.equal(h.member.balance, 0);
    await call(env, "POST", "/admin/points/status", { email: "host@example.com", status: "active" }, A);
    // the referrer is paid for 5 new members a quarter; new members past that still get theirs
    for (let i = 2; i <= 6; i++) { const x = await signup(env, "f" + i + "@example.com", { ref: code }); assert.equal(x.referral.gained, 25); assert.equal(x.referral.referrer_credited, i <= 5, "friend " + i); }
    me = (await call(env, "GET", "/api/points/me?quarter=" + Q, undefined, { token: a.token })).body;
    assert.deepEqual([me.balance, me.referral.count, me.referral.points], [125, 5, 125]);
    // referral points don't use up the daily site caps
    const e = await call(env, "POST", "/api/points/earn", { quarterId: Q, events: [{ action: "search", ref: "jazz" }, { action: "search", ref: "tacos" }, { action: "share", ref: "k1" }] }, { token: b.token });
    assert.equal(e.body.gained, 35); assert.equal(e.body.balance, 60);
    // a device that already gave its 25 for joining the email list doesn't move that 25 in again
    const dev = await call(env, "POST", "/api/points/migrate", { quarterId: Q, local: { v: 1, quarterId: Q, points: 25, refBonus: 25, code: "MCN-REFB-ONUS", started: TODAY, day: TODAY, searchQs: [], saveN: 0, shareKeys: [], saved: [] } }, { token: b.token });
    assert.equal(dev.body.imported, 0, JSON.stringify(dev.body));
    const fresh = await signup(env, "plain@example.com");
    const dev2 = await call(env, "POST", "/api/points/migrate", { quarterId: Q, local: { v: 1, quarterId: Q, points: 25, refBonus: 25, code: "MCN-REFB-ONU2", started: localDate(new Date(Date.now() - 86400000)), day: "2000-01-01", searchQs: [], saveN: 0, shareKeys: [], saved: [] } }, { token: fresh.token });
    assert.equal(dev2.body.imported, 25, "no account referral bonus: the device's 25 moves in like other device points");
    // a device's own referral code is kept at signup when it's free, so links shared before accounts still work
    const k = await signup(env, "keeper@example.com", { referral_code: "mcn-k2p9" }); assert.equal(k.member.referral_code, "MCN-K2P9");
    const k2 = await signup(env, "copycat@example.com", { referral_code: "MCN-K2P9" }); assert.notEqual(k2.member.referral_code, "MCN-K2P9");
    const viaKept = await signup(env, "viakept@example.com", { ref: "MCN-K2P9" }); assert.equal(viaKept.referral.referrer_credited, true);
    // admin sees who referred whom
    const look = (await call(env, "GET", "/admin/points/member?email=host@example.com", undefined, A)).body;
    assert.equal(look.referrals.count, 5); assert.equal(look.referrals.people.length, 5); assert.ok(look.referrals.people.every((p) => /^referred f?\w*@example\.com$/.test(p.note)));
    const lb = (await call(env, "GET", "/admin/points/member?email=friend@example.com", undefined, A)).body;
    assert.deepEqual(lb.referrals.referred_by, { email: "host@example.com", referral_code: code });
  });

  test("delete account removes identity, points and claims; its sessions stop working", async () => {
    const env = mkEnv(kind), s = await signup(env, "bye@example.com");
    await call(env, "POST", "/api/points/earn", { quarterId: Q, events: [{ action: "search", ref: "jazz" }] }, { token: s.token });
    assert.equal((await call(env, "POST", "/admin/delete-account", { email: "bye@example.com" }, { token: "wrong-token-wrong-token" })).status, 401);
    assert.equal((await call(env, "POST", "/admin/delete-account", { email: "bye@example.com" }, A)).body.deleted, true);
    assert.equal(await env.ACCOUNTS.get("user:bye@example.com"), null);
    assert.equal((await call(env, "GET", "/api/points/me", undefined, { token: s.token })).status, 401);
    assert.equal((await call(env, "GET", "/admin/points/member?email=bye@example.com", undefined, A)).status, 404);
    if (kind === "d1") assert.equal(env.POINTS._db.prepare("SELECT COUNT(*) AS n FROM ledger").get().n, 0);
  });
});

test("D1 is used when POINTS is bound; POINTS_STORE=kv forces KV; health says which", async () => {
  assert.equal((await call(mkEnv("d1"), "GET", "/health")).body.store, "d1");
  assert.equal((await call(mkEnv("d1", { POINTS_STORE: "kv" }), "GET", "/health")).body.store, "kv");
  assert.equal((await call(mkEnv("kv"), "GET", "/health")).body.store, "kv");
});
