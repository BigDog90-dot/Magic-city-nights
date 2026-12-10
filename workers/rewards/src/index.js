/* Magic City Nights optional accounts + Magic City Rewards points (Cloudflare Worker, free plan, no runtime dependencies).
   Spec: docs/points-system.md section 1 (implementation contract).
     Identity  : email + password accounts and sessions in KV (accounts.js).
     Points    : append-only ledger keyed by account uid, in D1 (binding POINTS) or KV, behind one interface (points-store.js).
     Rules     : points.js (site actions search/save/share live; referral live: 25 to each side at signup with a referral
                 link; newsletter_open/event_checkin/share_post PROPOSED, admin awards only).

   Member routes (JSON; "Authorization: Bearer <session token>" except signup/login):
     POST /api/accounts/signup  { email, password, quarterId?, ref?, referral_code?, first_name? } -> { ok, email, uid, token, expires, member, rewards, referral }
                                ref = the referral code from the link they came in on; referral_code = this device's own code to keep
     POST /api/accounts/login   { email, password, quarterId? }                     -> { ok, email, uid, token, expires, member, rewards }
     POST /api/accounts/logout
     GET  /api/points/me        ?quarter=YYYY-MM   (aliases: /api/accounts/me, /api/rewards)
     POST /api/points/earn      { quarterId, events:[{ action, ref, day? }] }       (alias: /api/rewards/earn)
     POST /api/points/migrate   { quarterId, local }                                (alias: /api/rewards/sync)
     POST /api/points/claim     { quarterId }
     POST /api/points/checkin   { code }      (off until REWARDS_RULES.checkinEnabled is true)
   Admin routes ("Authorization: Bearer <ADMIN_TOKEN>"; admin.html):
     GET  /admin/points/members ?q=&quarter=&limit=      GET  /admin/points/member ?email=&quarter=
     POST /admin/points/award   { email, action, points, ref?, note, idem }
     POST /admin/points/void    { ledger_id, note }       POST /admin/points/status { email, status }
     POST /admin/points/verify  { email, verified }       POST /admin/checkin-codes  GET /admin/checkin-codes ?active=1
     GET  /admin/redemptions ?status=&quarter=            POST /admin/redemptions/update { id, status, admin_note }
     GET  /admin/export.csv ?quarter=                     POST /admin/delete-account { email }
   GET /health */
import { allowedOrigin, corsHeaders, json, fail, readJson, timingSafeEqual, normalizeEmail, validateCredentials, hashPassword, verifyPassword, pbkdf2Iterations, b64url, randomBytes, randomCode, EMAIL_RE, LIMITS } from "./util.js";
import { makeAccountStore } from "./accounts.js";
import { makePointsStore } from "./points-store.js";
import { rules, localDate, pickQuarter, ensureMember, earn, migrateDevice, validateAward, award, memberView, claim, checkin, creditReferral, referralView } from "./points.js";

const STATUSES = ["active", "held", "banned"];
const REDEMPTION_STATUSES = ["requested", "approved", "sent", "denied"];

function ip(request) { return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local"; }
function isAdmin(request, env) {
  const token = env.ADMIN_TOKEN, m = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  return !!(token && String(token).length >= 16 && m && timingSafeEqual(m[1].trim(), String(token)));
}
function csvCell(v) { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"' : s; }

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    // Browsers on other sites can't use the API (no-Origin requests, like curl and tests, are allowed).
    if (request.headers.get("Origin") && !allowedOrigin(request, env) && path !== "/health") return fail("Origin not allowed", 403, request, env);
    const ok = (data, status) => json({ ok: true, ...data }, status || 200, request, env);
    const no = (msg, status, extra) => fail(msg, status, request, env, extra);
    const acc = makeAccountStore(env), ps = makePointsStore(env), R = rules(env);
    const day = localDate(new Date(), env.TIMEZONE);
    try {
      if (path === "/health") return ok({ service: "mcn-rewards", store: ps.kind });

      /* ---------- accounts ---------- */
      if (request.method === "POST" && path === "/api/accounts/signup") {
        if ((await acc.hits("signup:ip:" + ip(request))) >= LIMITS.signupPerIp) return no("Too many new accounts from this network. Try again in an hour.", 429, { "Retry-After": String(LIMITS.windowSignup) });
        const b = await readJson(request);
        const bad = validateCredentials(b.email, b.password);
        if (bad) return no(bad, 400);
        const email = normalizeEmail(b.email);
        if (await acc.getUser(email)) return no("That email already has an account. Sign in instead.", 409);
        await acc.bump("signup:ip:" + ip(request), LIMITS.windowSignup);
        const user = { uid: b64url(randomBytes(12)), email, created: new Date().toISOString(), ...(await hashPassword(b.password, null, pbkdf2Iterations(env))) };
        await acc.putUser(user);
        const referrer = typeof b.ref === "string" && b.ref ? await ps.getMemberByReferral(b.ref.trim().toUpperCase().slice(0, 12)) : null;
        const okRef = referrer && referrer.email !== email && referrer.status === "active" ? referrer : null;
        const m = await ensureMember(ps, user, { first_name: typeof b.first_name === "string" ? b.first_name.trim().slice(0, 40) : null, referred_by: okRef ? okRef.uid : null, referral_code: typeof b.referral_code === "string" ? b.referral_code.trim().toUpperCase() : "" });
        const sq = pickQuarter(b.quarterId, day);
        const credit = okRef ? await creditReferral(ps, okRef, m, R, sq, day) : { referee: 0, referrer: 0, reason: referrer ? (referrer.email === email ? "self" : "referrer-not-active") : (b.ref ? "unknown-code" : "none") };
        const sess = await acc.createSession(user);
        const v = await memberView(ps, m, R, sq, day);
        return ok({ email, uid: user.uid, ...sess, member: v, rewards: v.rewards, referral: { gained: credit.referee, referrer_credited: credit.referrer > 0, reason: credit.reason } }, 201);
      }
      if (request.method === "POST" && path === "/api/accounts/login") {
        const b = await readJson(request), email = normalizeEmail(b.email), slow = { "Retry-After": String(LIMITS.windowLogin) };
        if ((await acc.bump("login:ip:" + ip(request), LIMITS.windowLogin)) > LIMITS.loginPerIp) return no("Too many sign-in attempts. Wait 15 minutes and try again.", 429, slow);
        if (email && (await acc.hits("login:fail:" + email)) >= LIMITS.loginFailPerEmail) return no("Too many wrong passwords for this email. Wait 15 minutes and try again.", 429, slow);
        if (!email || !EMAIL_RE.test(email) || typeof b.password !== "string" || !b.password) return no("Enter your email and password.", 400);
        const user = await acc.getUser(email);
        // Same work and the same message whether or not the email exists.
        const good = user ? await verifyPassword(b.password, user) : (await hashPassword(b.password, null, pbkdf2Iterations(env)), false);
        if (!good) { await acc.bump("login:fail:" + email, LIMITS.windowLogin); return no("Email or password is incorrect.", 401); }
        await acc.clearHits("login:fail:" + email);
        const sess = await acc.createSession(user);
        const m = await ensureMember(ps, user);
        const v = await memberView(ps, m, R, pickQuarter(b.quarterId, day), day);
        return ok({ email, uid: user.uid, ...sess, member: v, rewards: v.rewards });
      }
      if (request.method === "POST" && path === "/api/accounts/logout") {
        const s = await acc.sessionUser(request);
        if (s) await acc.deleteSession(s.sessionId);
        return ok({});
      }

      /* ---------- member points ---------- */
      if (path.startsWith("/api/points/") || path === "/api/rewards" || path.startsWith("/api/rewards/") || path === "/api/accounts/me") {
        const s = await acc.sessionUser(request);
        if (!s) return no("Please sign in again.", 401);
        const m = await ensureMember(ps, s.user);
        if (request.method === "GET" && (path === "/api/points/me" || path === "/api/accounts/me" || path === "/api/rewards")) {
          const v = await memberView(ps, m, R, pickQuarter(url.searchParams.get("quarter"), day), day);
          return ok({ ...v, created: s.user.created });
        }
        if (request.method === "POST") {
          const b = await readJson(request), q = pickQuarter(b.quarterId || (b.local && b.local.quarterId), day);
          if (path === "/api/points/earn" || path === "/api/rewards/earn") {
            const events = Array.isArray(b.events) ? b.events : [{ action: b.action || b.kind, ref: b.ref !== undefined ? b.ref : b.arg }];
            const r = await earn(ps, m, events, R, q, day);
            const v = await memberView(ps, m, R, q, day);
            return ok({ balance: v.balance, gained: r.gained, maxed: r.maxed, rewards: v.rewards });
          }
          if (path === "/api/points/migrate" || path === "/api/rewards/sync") {
            const r = await migrateDevice(ps, m, b.local, R, q, day);
            const v = await memberView(ps, m, R, q, day);
            return ok({ balance: v.balance, imported: r.imported, reason: r.reason, rewards: v.rewards });
          }
          if (path === "/api/points/claim") {
            const r = await claim(ps, m, R, q, day);
            if (r.error) return json({ ok: false, error: r.error, needsVerification: !!r.needsVerification }, r.status, request, env);
            return ok({ claim: r.claim, created: r.created });
          }
          if (path === "/api/points/checkin") {
            const r = await checkin(ps, m, R, b.code, q, day);
            if (r.error) return no(r.error, r.status);
            return ok({ balance: await ps.balance(m.uid, q), gained: r.gained, event_label: r.event_label });
          }
        }
        return no("Not found", 404);
      }

      /* ---------- admin ---------- */
      if (path.startsWith("/admin/")) {
        if (!isAdmin(request, env)) return no("Unauthorized", 401);
        const q = pickQuarter(url.searchParams.get("quarter"), day);
        const byEmail = async (e) => ps.getMemberByEmail(normalizeEmail(e));
        if (request.method === "GET" && path === "/admin/points/members") {
          const list = await ps.listMembers({ q: normalizeEmail(url.searchParams.get("q") || ""), quarter: q, limit: Number(url.searchParams.get("limit")) || 50 });
          return ok({ quarter: q, members: list.map((x) => ({ uid: x.uid, email: x.email, first_name: x.first_name, balance: x.balance, status: x.status, kit_state: x.kit_state, email_verified: !!x.email_verified, created_at: x.created_at })) });
        }
        if (request.method === "GET" && path === "/admin/points/member") {
          const m = await byEmail(url.searchParams.get("email"));
          if (!m) return no("No account with that email.", 404);
          const by = m.referred_by ? await ps.getMember(m.referred_by) : null;
          const referrals = { ...(await referralView(ps, m, q)), points_each: R.referral.points, perQuarter: R.referral.referralsPerQuarter, referred_by: by ? { email: by.email, referral_code: by.referral_code } : null,
            people: (await ps.rows(m.uid, { action: "referral", limit: 200 })).filter((r) => r.source === "referral").map((r) => ({ day: r.day, quarter_id: r.quarter_id, points: r.points, note: r.note, voided: !!r.voided, ledger_id: r.id })) };
          return ok({ quarter: q, member: { ...m, email_verified: !!m.email_verified }, balance: await ps.balance(m.uid, q), ledger: (await ps.rows(m.uid, { quarter: q, limit: 500 })), redemptions: await ps.listRedemptions({ uid: m.uid }), proposed: R.proposed, referrals });
        }
        if (request.method === "GET" && path === "/admin/checkin-codes") return ok({ codes: await ps.listCodes({ active: url.searchParams.get("active") === "1" }) });
        if (request.method === "GET" && path === "/admin/redemptions") return ok({ redemptions: await ps.listRedemptions({ status: url.searchParams.get("status") || "", quarter: url.searchParams.get("quarter") || "" }) });
        if (request.method === "GET" && path === "/admin/export.csv") {
          const cols = ["id", "created_at", "day", "quarter_id", "uid", "email", "action", "points", "ref", "source", "note", "voided", "voided_note", "created_by"];
          const lines = [cols.join(",")].concat((await ps.exportRows(q)).map((r) => cols.map((c) => csvCell(r[c])).join(",")));
          return new Response(lines.join("\r\n") + "\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="mcn-points-' + q + '.csv"', "Cache-Control": "no-store", ...corsHeaders(request, env) } });
        }
        if (request.method === "POST") {
          const b = await readJson(request);
          if (path === "/admin/points/award") {
            const bad = validateAward(b);
            if (bad) return no(bad, 400);
            const m = await byEmail(b.email);
            if (!m) return no("No account with that email.", 404);
            const aq = pickQuarter(b.quarterId, day);
            const r = await award(ps, m, b, aq, day);
            return ok({ applied: r.applied, duplicate: !r.inserted && r.reason !== "balance-already-0", ledger_id: r.id, balance: await ps.balance(m.uid, aq), reason: r.reason || null });
          }
          if (path === "/admin/points/void") {
            const note = String(b.note || "").trim();
            if (note.length < 3) return no("note is required", 400);
            const row = await ps.getRow(b.ledger_id);
            if (!row) return no("No ledger row with that id.", 404);
            const v = await ps.voidRow(b.ledger_id, note.slice(0, 200));
            return ok({ row: v, balance: await ps.balance(row.uid, row.quarter_id) });
          }
          if (path === "/admin/points/status") {
            if (!STATUSES.includes(b.status)) return no("status must be one of: " + STATUSES.join(", "), 400);
            const m = await byEmail(b.email); if (!m) return no("No account with that email.", 404);
            return ok({ member: await ps.updateMember(m.uid, { status: b.status }) });
          }
          if (path === "/admin/points/verify") {
            const m = await byEmail(b.email); if (!m) return no("No account with that email.", 404);
            return ok({ member: await ps.updateMember(m.uid, { email_verified: b.verified === false ? 0 : 1 }) });
          }
          if (path === "/admin/checkin-codes") {
            const pts = Number(b.points), from = String(b.valid_from || ""), until = String(b.valid_until || "");
            if (!b.event_id || !Number.isInteger(pts) || pts <= 0 || pts > 1000 || isNaN(Date.parse(from)) || isNaN(Date.parse(until)) || from >= until) return no("Need event_id, points (1-1000), valid_from < valid_until (ISO dates)", 400);
            const c = await ps.createCode({ code: randomCode(6), event_id: String(b.event_id).slice(0, 80), label: b.label ? String(b.label).slice(0, 120) : null, points: pts, valid_from: new Date(from).toISOString(), valid_until: new Date(until).toISOString(), max_uses: b.max_uses == null || b.max_uses === "" ? null : Math.max(1, Number(b.max_uses) | 0) });
            return ok({ code: c.code, checkin_code: c }, 201);
          }
          if (path === "/admin/redemptions/update") {
            if (!REDEMPTION_STATUSES.includes(b.status)) return no("status must be one of: " + REDEMPTION_STATUSES.join(", "), 400);
            const r = await ps.updateRedemption(b.id, { status: b.status, admin_note: b.admin_note ? String(b.admin_note).slice(0, 300) : null });
            return r ? ok({ redemption: r }) : no("No redemption with that id.", 404);
          }
          if (path === "/admin/delete-account") {
            const email = normalizeEmail(b.email), user = await acc.getUser(email);
            const m = await ps.getMemberByEmail(email);
            if (m) await ps.deleteMember(m.uid);
            if (!user) return ok({ deleted: !!m });
            await acc.deleteUser(email);
            if (!m) await ps.deleteMember(user.uid);
            return ok({ deleted: true }); // sessions stop working now (no account) and expire on their own
          }
        }
      }
      return no("Not found", 404);
    } catch (err) {
      const client = err instanceof SyntaxError || (err && err.message === "Body too large");
      return no(err instanceof SyntaxError ? "Bad JSON" : client ? "Body too large" : "Server error", client ? 400 : 500);
    }
  }
};
