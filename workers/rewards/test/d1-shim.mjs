// A tiny D1 stand-in for tests, on Node's built-in SQLite (node:sqlite, Node 22.5+). Loads ../schema.sql.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

export function makeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const norm = (a) => a.map((v) => (v === undefined ? null : typeof v === "boolean" ? (v ? 1 : 0) : v));
  function stmt(sql, args = []) {
    // D1 uses ?1, ?2...; node:sqlite supports the same numbered params.
    return {
      bind: (...a) => stmt(sql, a),
      first: async () => { const r = db.prepare(sql).get(...norm(args)); return r ? { ...r } : null; },
      all: async () => ({ results: db.prepare(sql).all(...norm(args)).map((r) => ({ ...r })) }),
      run: async () => { const r = db.prepare(sql).run(...norm(args)); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
      _exec: () => db.prepare(sql).run(...norm(args))
    };
  }
  return {
    prepare: (sql) => stmt(sql),
    batch: async (list) => { db.exec("BEGIN"); try { const out = list.map((s) => s._exec()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } },
    _db: db
  };
}
