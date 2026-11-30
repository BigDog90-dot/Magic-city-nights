/* Identity: accounts, sessions and rate limits. Always in Workers KV (binding ACCOUNTS), per the points-system contract:
     user:<email>        { uid, email, salt, hash, iter, created }   PBKDF2-SHA256 salted hash, never the password
     sess:<sha256(tok)>  { uid, email, exp }                         30 days, expires on its own
     rl:<bucket>         rate-limit counters (expire on their own) */
import { b64url, randomBytes, sha256Hex } from "./util.js";

export const SESSION_DAYS = 30;

export class AccountStore {
  constructor(kv) { this.kv = kv; }
  async _get(k) { const raw = await this.kv.get(k); return raw ? JSON.parse(raw) : null; }
  async _put(k, v, ttl) { await this.kv.put(k, JSON.stringify(v), ttl ? { expirationTtl: Math.max(60, ttl) } : undefined); }
  getUser(email) { return this._get("user:" + email); }
  putUser(user) { return this._put("user:" + user.email, user); }
  deleteUser(email) { return this.kv.delete("user:" + email); }
  getSession(id) { return this._get("sess:" + id); }
  putSession(id, data, ttl) { return this._put("sess:" + id, data, ttl); }
  deleteSession(id) { return this.kv.delete("sess:" + id); }
  async hits(bucket) { return Number(await this.kv.get("rl:" + bucket)) || 0; }
  async bump(bucket, ttl) {
    const n = (await this.hits(bucket)) + 1;
    await this.kv.put("rl:" + bucket, String(n), { expirationTtl: Math.max(60, ttl) });
    return n;
  }
  clearHits(bucket) { return this.kv.delete("rl:" + bucket); }

  async createSession(user) {
    const token = b64url(randomBytes(32));
    const exp = Date.now() + SESSION_DAYS * 86400000;
    await this.putSession(await sha256Hex(token), { uid: user.uid, email: user.email, exp }, SESSION_DAYS * 86400);
    return { token, expires: new Date(exp).toISOString() };
  }
  /** The signed-in user for a request (Bearer token), or null. Also null when the account was deleted. */
  async sessionUser(request) {
    const m = (request.headers.get("Authorization") || "").match(/^Bearer\s+([A-Za-z0-9_-]{20,})$/);
    if (!m) return null;
    const id = await sha256Hex(m[1]);
    const s = await this.getSession(id);
    if (!s) return null;
    if (!s.exp || s.exp < Date.now()) { await this.deleteSession(id); return null; }
    const user = await this.getUser(s.email);
    if (!user || user.uid !== s.uid) { await this.deleteSession(id); return null; }
    return { sessionId: id, user };
  }
}
export function makeAccountStore(env) { return new AccountStore(env.ACCOUNTS); }
