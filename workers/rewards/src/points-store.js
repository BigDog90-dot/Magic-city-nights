/* Points storage behind one interface (docs/points-system.md section 1). Two implementations:
     D1PointsStore  - Cloudflare D1 (binding POINTS, database mcn-points, schema.sql). Recommended.
     KVPointsStore  - Workers KV (binding ACCOUNTS), same behavior, for launching without D1. Note KV's free plan
                      allows 1,000 writes a day, and every point earned is a write.
   makePointsStore(env) picks D1 when POINTS is bound (and POINTS_STORE isn't "kv"), else KV.
   A future Supabase or Google Sheet store only has to implement these methods:

     getMember(uid) / getMemberByEmail(email) / getMemberByReferral(code) / createMember(m) / updateMember(uid, fields)
     listMembers({ q, quarter, limit })                    -> [{ ...member, balance }] sorted by balance desc
     deleteMember(uid)                                     -> removes member, ledger, redemptions (privacy deletion only)
     insert(row)                                           -> { inserted, id }   INSERT OR IGNORE on row.idem_key
     hasIdem(key) / balance(uid, quarter) / countDay(uid, day, action)
     rows(uid, { quarter, limit, day, action })            -> ledger rows, newest first
     getRow(id) / voidRow(id, note)
     createCode(c) / getCode(code) / useCode(code) / listCodes({ active, now })
     createRedemption(r) / getRedemption(uid, quarter) / listRedemptions({ status, quarter }) / updateRedemption(id, fields)
     exportRows(quarter)

   Ledger row: { id, uid, email, action, points, quarter_id, day, ref, source, note, idem_key, voided, voided_note, created_by, created_at } */

const now = () => new Date().toISOString();

export class D1PointsStore {
  constructor(db) { this.db = db; this.kind = "d1"; }
  q(sql, ...args) { return this.db.prepare(sql).bind(...args); }
  getMember(uid) { return this.q("SELECT * FROM members WHERE uid = ?1", uid).first(); }
  getMemberByEmail(email) { return this.q("SELECT * FROM members WHERE email = ?1", email).first(); }
  getMemberByReferral(code) { return this.q("SELECT * FROM members WHERE referral_code = ?1", code).first(); }
  async createMember(m) {
    await this.q("INSERT OR IGNORE INTO members (uid, email, first_name, referral_code, referred_by, email_verified, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, 'active', ?6, ?6)",
      m.uid, m.email, m.first_name || null, m.referral_code, m.referred_by || null, m.created_at || now()).run();
    return this.getMember(m.uid);
  }
  async updateMember(uid, fields) {
    const allowed = ["email", "first_name", "email_verified", "status", "kit_subscriber_id", "kit_state", "kit_opens_seen"];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return this.getMember(uid);
    const sets = keys.map((k, i) => k + " = ?" + (i + 2)).join(", ");
    await this.q("UPDATE members SET " + sets + ", updated_at = ?" + (keys.length + 2) + " WHERE uid = ?1", uid, ...keys.map((k) => fields[k]), now()).run();
    return this.getMember(uid);
  }
  async listMembers({ q = "", quarter, limit = 50 } = {}) {
    const r = await this.q("SELECT m.*, COALESCE((SELECT SUM(points) FROM ledger l WHERE l.uid = m.uid AND l.quarter_id = ?1 AND l.voided = 0), 0) AS balance FROM members m WHERE m.email LIKE ?2 ORDER BY balance DESC, m.created_at ASC LIMIT ?3",
      quarter, "%" + q.replace(/[%_]/g, "") + "%", Math.min(200, limit)).all();
    return r.results || [];
  }
  async deleteMember(uid) {
    await this.db.batch([
      this.q("DELETE FROM ledger WHERE uid = ?1", uid),
      this.q("DELETE FROM redemptions WHERE uid = ?1", uid),
      this.q("UPDATE members SET referred_by = NULL WHERE referred_by = ?1", uid),
      this.q("DELETE FROM members WHERE uid = ?1", uid)
    ]);
  }
  async insert(r) {
    const res = await this.q("INSERT OR IGNORE INTO ledger (uid, email, action, points, quarter_id, day, ref, source, note, idem_key, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
      r.uid, r.email, r.action, r.points, r.quarter_id, r.day, r.ref || null, r.source, r.note || null, r.idem_key, r.created_by || "system", r.created_at || now()).run();
    const inserted = !!(res.meta && res.meta.changes);
    return { inserted, id: inserted ? res.meta.last_row_id : null };
  }
  async hasIdem(key) { return !!(await this.q("SELECT 1 AS x FROM ledger WHERE idem_key = ?1", key).first()); }
  async balance(uid, quarter) { const r = await this.q("SELECT COALESCE(SUM(points),0) AS balance FROM ledger WHERE uid = ?1 AND quarter_id = ?2 AND voided = 0", uid, quarter).first(); return r ? Number(r.balance) : 0; }
  async countDay(uid, day, action) { const r = await this.q("SELECT COUNT(*) AS n FROM ledger WHERE uid = ?1 AND day = ?2 AND action = ?3 AND voided = 0 AND points > 0", uid, day, action).first(); return r ? Number(r.n) : 0; }
  async rows(uid, { quarter, limit = 20, day, action } = {}) {
    let sql = "SELECT * FROM ledger WHERE uid = ?1", args = [uid];
    if (quarter) { args.push(quarter); sql += " AND quarter_id = ?" + args.length; }
    if (day) { args.push(day); sql += " AND day = ?" + args.length; }
    if (action) { args.push(action); sql += " AND action = ?" + args.length; }
    args.push(Math.min(1000, limit)); sql += " ORDER BY id DESC LIMIT ?" + args.length;
    return (await this.q(sql, ...args).all()).results || [];
  }
  getRow(id) { return this.q("SELECT * FROM ledger WHERE id = ?1", Number(id)).first(); }
  async voidRow(id, note) {
    await this.q("UPDATE ledger SET voided = 1, voided_note = ?2 WHERE id = ?1 AND voided = 0", Number(id), note).run();
    return this.getRow(id);
  }
  async createCode(c) {
    await this.q("INSERT INTO checkin_codes (code, event_id, label, points, valid_from, valid_until, max_uses, uses, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8)",
      c.code, c.event_id, c.label || null, c.points, c.valid_from, c.valid_until, c.max_uses == null ? null : c.max_uses, now()).run();
    return this.getCode(c.code);
  }
  getCode(code) { return this.q("SELECT * FROM checkin_codes WHERE code = ?1", code).first(); }
  async useCode(code) { await this.q("UPDATE checkin_codes SET uses = uses + 1 WHERE code = ?1", code).run(); }
  async listCodes({ active, now: t } = {}) {
    const r = active ? await this.q("SELECT * FROM checkin_codes WHERE valid_until >= ?1 ORDER BY valid_from", t || now()).all() : await this.q("SELECT * FROM checkin_codes ORDER BY created_at DESC LIMIT 200").all();
    return r.results || [];
  }
  async createRedemption(r) {
    const res = await this.q("INSERT OR IGNORE INTO redemptions (uid, email, quarter_id, points, reward, claim_code, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'requested', ?7, ?7)",
      r.uid, r.email, r.quarter_id, r.points, r.reward, r.claim_code, now()).run();
    return { inserted: !!(res.meta && res.meta.changes), claim: await this.getRedemption(r.uid, r.quarter_id) };
  }
  getRedemption(uid, quarter) { return this.q("SELECT * FROM redemptions WHERE uid = ?1 AND quarter_id = ?2", uid, quarter).first(); }
  async listRedemptions({ status, quarter, uid } = {}) {
    let sql = "SELECT * FROM redemptions WHERE 1 = 1", args = [];
    if (status) { args.push(status); sql += " AND status = ?" + args.length; }
    if (quarter) { args.push(quarter); sql += " AND quarter_id = ?" + args.length; }
    if (uid) { args.push(uid); sql += " AND uid = ?" + args.length; }
    return (await this.q(sql + " ORDER BY id DESC LIMIT 500", ...args).all()).results || [];
  }
  async updateRedemption(id, f) {
    await this.q("UPDATE redemptions SET status = ?2, admin_note = ?3, updated_at = ?4 WHERE id = ?1", Number(id), f.status, f.admin_note || null, now()).run();
    return this.q("SELECT * FROM redemptions WHERE id = ?1", Number(id)).first();
  }
  async exportRows(quarter) { return (await this.q("SELECT * FROM ledger WHERE quarter_id = ?1 ORDER BY id", quarter).all()).results || []; }
}

/* KV version: one JSON list per member. Fine for a small launch; switch to D1 before KV's 1,000 writes/day bites. */
export class KVPointsStore {
  constructor(kv) { this.kv = kv; this.kind = "kv"; }
  async _get(k, dflt = null) { const raw = await this.kv.get(k); return raw ? JSON.parse(raw) : dflt; }
  _put(k, v) { return this.kv.put(k, JSON.stringify(v)); }
  getMember(uid) { return this._get("pm:" + uid); }
  async getMemberByEmail(email) { const uid = await this.kv.get("pme:" + email); return uid ? this.getMember(uid) : null; }
  async getMemberByReferral(code) { const uid = await this.kv.get("pmr:" + code); return uid ? this.getMember(uid) : null; }
  async createMember(m) {
    const have = await this.getMember(m.uid);
    if (have) return have;
    const row = { uid: m.uid, email: m.email, first_name: m.first_name || null, referral_code: m.referral_code, referred_by: m.referred_by || null, email_verified: 0, kit_subscriber_id: null, kit_state: null, kit_opens_seen: 0, status: "active", created_at: m.created_at || now(), updated_at: now() };
    await this._put("pm:" + m.uid, row);
    await this.kv.put("pme:" + m.email, m.uid);
    await this.kv.put("pmr:" + m.referral_code, m.uid);
    const idx = await this._get("pm-index", []); if (!idx.includes(m.uid)) { idx.push(m.uid); await this._put("pm-index", idx); }
    return row;
  }
  async updateMember(uid, fields) {
    const m = await this.getMember(uid); if (!m) return null;
    for (const k of ["email", "first_name", "email_verified", "status", "kit_subscriber_id", "kit_state", "kit_opens_seen"]) if (k in fields) m[k] = fields[k];
    m.updated_at = now(); await this._put("pm:" + uid, m); return m;
  }
  async listMembers({ q = "", quarter, limit = 50 } = {}) {
    const out = [];
    for (const uid of await this._get("pm-index", [])) {
      const m = await this.getMember(uid); if (!m || !m.email.includes(q)) continue;
      out.push({ ...m, balance: await this.balance(uid, quarter) });
    }
    return out.sort((a, b) => b.balance - a.balance || a.created_at.localeCompare(b.created_at)).slice(0, Math.min(200, limit));
  }
  async deleteMember(uid) {
    const m = await this.getMember(uid);
    if (m) { await this.kv.delete("pme:" + m.email); await this.kv.delete("pmr:" + m.referral_code); }
    for (const r of await this._get("pl:" + uid, [])) await this.kv.delete("pi:" + r.idem_key);
    await this.kv.delete("pm:" + uid); await this.kv.delete("pl:" + uid); await this.kv.delete("pd:" + uid);
    await this._put("pm-index", (await this._get("pm-index", [])).filter((x) => x !== uid));
  }
  async insert(r) {
    if (await this.kv.get("pi:" + r.idem_key)) return { inserted: false, id: null };
    const list = await this._get("pl:" + r.uid, []);
    const seq = (list.length ? Number(String(list[list.length - 1].id).split(".")[1]) : 0) + 1;
    const row = { id: r.uid + "." + seq, uid: r.uid, email: r.email, action: r.action, points: r.points, quarter_id: r.quarter_id, day: r.day, ref: r.ref || null, source: r.source, note: r.note || null, idem_key: r.idem_key, voided: 0, voided_note: null, created_by: r.created_by || "system", created_at: r.created_at || now() };
    list.push(row);
    await this._put("pl:" + r.uid, list);
    await this.kv.put("pi:" + r.idem_key, row.id);
    return { inserted: true, id: row.id };
  }
  async hasIdem(key) { return !!(await this.kv.get("pi:" + key)); }
  async _rows(uid) { return this._get("pl:" + uid, []); }
  async balance(uid, quarter) { return (await this._rows(uid)).filter((r) => r.quarter_id === quarter && !r.voided).reduce((s, r) => s + r.points, 0); }
  async countDay(uid, day, action) { return (await this._rows(uid)).filter((r) => r.day === day && r.action === action && !r.voided && r.points > 0).length; }
  async rows(uid, { quarter, limit = 20, day, action } = {}) {
    return (await this._rows(uid)).filter((r) => (!quarter || r.quarter_id === quarter) && (!day || r.day === day) && (!action || r.action === action)).reverse().slice(0, Math.min(1000, limit));
  }
  async getRow(id) { const uid = String(id).split(".")[0]; return (await this._rows(uid)).find((r) => r.id === String(id)) || null; }
  async voidRow(id, note) {
    const uid = String(id).split(".")[0], list = await this._rows(uid), r = list.find((x) => x.id === String(id));
    if (!r) return null;
    if (!r.voided) { r.voided = 1; r.voided_note = note; await this._put("pl:" + uid, list); }
    return r;
  }
  async createCode(c) {
    if (await this.getCode(c.code)) throw new Error("UNIQUE constraint failed: checkin_codes.code");
    const row = { code: c.code, event_id: c.event_id, label: c.label || null, points: c.points, valid_from: c.valid_from, valid_until: c.valid_until, max_uses: c.max_uses == null ? null : c.max_uses, uses: 0, created_at: now() };
    await this._put("pc:" + c.code, row);
    const idx = await this._get("pc-index", []); idx.push(c.code); await this._put("pc-index", idx);
    return row;
  }
  getCode(code) { return this._get("pc:" + code); }
  async useCode(code) { const c = await this.getCode(code); if (c) { c.uses++; await this._put("pc:" + code, c); } }
  async listCodes({ active, now: t } = {}) {
    const out = []; for (const code of await this._get("pc-index", [])) { const c = await this.getCode(code); if (c && (!active || c.valid_until >= (t || now()))) out.push(c); }
    return out;
  }
  async createRedemption(r) {
    const have = await this.getRedemption(r.uid, r.quarter_id);
    if (have) return { inserted: false, claim: have };
    const idx = await this._get("pd-index", []);
    const row = { id: idx.length + 1, uid: r.uid, email: r.email, quarter_id: r.quarter_id, points: r.points, reward: r.reward, claim_code: r.claim_code, status: "requested", admin_note: null, created_at: now(), updated_at: now() };
    const mine = await this._get("pd:" + r.uid, []); mine.push(row); await this._put("pd:" + r.uid, mine);
    idx.push(r.uid + ":" + row.id); await this._put("pd-index", idx);
    return { inserted: true, claim: row };
  }
  async getRedemption(uid, quarter) { return (await this._get("pd:" + uid, [])).find((x) => x.quarter_id === quarter) || null; }
  async listRedemptions({ status, quarter, uid } = {}) {
    const uids = uid ? [uid] : [...new Set((await this._get("pd-index", [])).map((x) => x.split(":")[0]))];
    const out = []; for (const u of uids) for (const r of await this._get("pd:" + u, [])) if ((!status || r.status === status) && (!quarter || r.quarter_id === quarter)) out.push(r);
    return out.sort((a, b) => b.id - a.id);
  }
  async updateRedemption(id, f) {
    const key = (await this._get("pd-index", [])).find((x) => x.split(":")[1] === String(id)); if (!key) return null;
    const uid = key.split(":")[0], mine = await this._get("pd:" + uid, []), r = mine.find((x) => String(x.id) === String(id));
    r.status = f.status; r.admin_note = f.admin_note || null; r.updated_at = now(); await this._put("pd:" + uid, mine); return r;
  }
  async exportRows(quarter) { const out = []; for (const uid of await this._get("pm-index", [])) for (const r of await this._rows(uid)) if (r.quarter_id === quarter) out.push(r); return out; }
}

export function makePointsStore(env) {
  if (env.POINTS && String(env.POINTS_STORE || "").toLowerCase() !== "kv") return new D1PointsStore(env.POINTS);
  return new KVPointsStore(env.ACCOUNTS);
}
