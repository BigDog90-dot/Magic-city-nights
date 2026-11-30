/* HTTP, CORS and crypto helpers for the mcn-rewards Worker. */
export const SITE_ORIGINS = ["https://magiccitynights.com", "https://www.magiccitynights.com"];
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PASSWORD_MIN = 8;
// Login: 20 tries per IP and 5 wrong passwords per email per 15 minutes. Signup: 5 new accounts per IP per hour.
export const LIMITS = { loginPerIp: 20, loginFailPerEmail: 5, signupPerIp: 5, windowLogin: 900, windowSignup: 3600 };
// Web Crypto in Workers allows at most 100,000 PBKDF2 iterations. Each user record keeps its own count, so lowering
// PBKDF2_ITERATIONS later (a var) only affects new passwords; old ones still verify.
export const PBKDF2_DEFAULT = 100000;

export function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return "";
  const extra = String((env && env.ALLOWED_ORIGINS) || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return SITE_ORIGINS.concat(extra).includes(origin) ? origin : "";
}
export function corsHeaders(request, env) {
  const origin = allowedOrigin(request, env);
  const h = { "Vary": "Origin" };
  if (origin) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    h["Access-Control-Max-Age"] = "86400";
    h["Access-Control-Expose-Headers"] = "Content-Disposition, Retry-After";
  }
  return h;
}
export function json(data, status, request, env, extra) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(request, env), ...(extra || {}) }
  });
}
export function fail(msg, status, request, env, extra) { return json({ ok: false, error: msg }, status, request, env, extra); }
export async function readJson(request) {
  const text = await request.text();
  if (text.length > 16384) throw new Error("Body too large");
  if (!text.trim()) return {};
  const v = JSON.parse(text);
  return v && typeof v === "object" ? v : {};
}
export function randomBytes(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; }
export function b64url(bytes) {
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromB64url(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
export async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function timingSafeEqual(a, b) {
  const x = typeof a === "string" ? new TextEncoder().encode(a) : a;
  const y = typeof b === "string" ? new TextEncoder().encode(b) : b;
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}
export function normalizeEmail(e) { return String(e || "").trim().toLowerCase(); }
export function validateCredentials(email, password) {
  const e = normalizeEmail(email);
  if (!e || e.length > 254 || !EMAIL_RE.test(e)) return "Enter a valid email address.";
  if (typeof password !== "string" || password.length < PASSWORD_MIN) return "Password must be at least " + PASSWORD_MIN + " characters.";
  if (password.length > 200) return "Password is too long.";
  return "";
}
export function pbkdf2Iterations(env) {
  const n = Number(env && env.PBKDF2_ITERATIONS);
  return Number.isInteger(n) && n >= 10000 && n <= 100000 ? n : PBKDF2_DEFAULT;
}
/** PBKDF2-SHA256 with a random 16-byte salt. Returns { salt, hash, iter }. */
export async function hashPassword(password, saltB64, iterations = PBKDF2_DEFAULT) {
  const salt = saltB64 ? fromB64url(saltB64) : randomBytes(16);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return { salt: b64url(salt), hash: b64url(new Uint8Array(bits)), iter: iterations };
}
export async function verifyPassword(password, user) {
  const { hash } = await hashPassword(password, user.salt, user.iter || PBKDF2_DEFAULT);
  return timingSafeEqual(hash, user.hash);
}
// djb2, the same as index.html's hash(), so search and share refs match on both sides
export function djb2(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
export const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
export function randomCode(n) { const b = randomBytes(n); let s = ""; for (let i = 0; i < n; i++) s += CODE_ABC[b[i] % CODE_ABC.length]; return s; }
