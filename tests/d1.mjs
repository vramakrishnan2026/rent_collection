// A small stand-in for Cloudflare D1, on Node's built-in SQLite, for tests.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

// D1_DELAY_MS=200 makes every database trip wait, like a database far from the phone (to measure screens).
const DELAY = Number(process.env.D1_DELAY_MS || 0);
const trip = () => (DELAY ? new Promise((r) => setTimeout(r, DELAY)) : null);
export const trips = { n: 0 };

export function makeD1() {
  const sqlite = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) sqlite.exec(readFileSync(new URL(f, dir), 'utf8'));

  const fix = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const stmt = (sql, params = []) => ({
    bind: (...p) => stmt(sql, p.map(fix)),
    async first() {
      trips.n++; await trip();
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all() {
      trips.n++; await trip();
      return { results: sqlite.prepare(sql).all(...params), success: true, meta: {} };
    },
    async run() {
      trips.n++; await trip();
      const r = sqlite.prepare(sql).run(...params);
      return { results: [], success: true, meta: { changes: Number(r.changes) } };
    },
    _exec() {
      const s = sqlite.prepare(sql);
      return /^\s*(select|with)/i.test(sql)
        ? { results: s.all(...params), success: true, meta: {} }
        : { results: [], success: true, meta: { changes: Number(s.run(...params).changes) } };
    },
  });
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      trips.n++; await trip();
      sqlite.exec('BEGIN');
      try {
        const out = list.map((s) => s._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
