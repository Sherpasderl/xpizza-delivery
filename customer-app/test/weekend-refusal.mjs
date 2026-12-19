// TEST-ONLY: the server's 400 weekend_only refusal, from the REAL writers (rule 29). RE-PINNED at asm21 (2e, 12-19) on 5f B5 commit B
// + B12b FINAL, as its PROVISIONAL note planned («a mechanical refresh of this reader, not a behaviour change»):
//  - `item` + `message` = menu-pricing.js weekendRefusal itself (the ONE verdict both order handlers call), judging the dish on a
//    weekday (Honduras wall clock) over tables that STATE their pricing pair (B5: no restaurant default; the functions fixture
//    test/_code-tables.js codeTables, the code seed's own pair) — the message is now built on the server (B12b §2.4);
//  - the body's shape = read from BOTH order handlers' literal in index.js (createOrder + chargeOnlineOrder), which must agree:
//    status 400, `error: 'weekend_only'`, `item: weekendBad.violation`, `message: weekendBad.message`. The app never reads `message`.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'xpizza-functions');
const req = createRequire(import.meta.url);
const MP = req(join(FN, 'menu-pricing.js'));
const CT = req(join(FN, 'test', '_code-tables.js'));
const WEEKDAY_MS = Date.UTC(2026, 11, 16, 18);   // Wednesday 16 Dec 2026, 12:00 in Honduras (UTC−6)

// every literal `res.status(400).json({ ok: false, error: 'weekend_only', item: weekendBad.violation, message: weekendBad.message })` in index.js
export function weekendLiterals() {
  const src = readFileSync(join(FN, 'index.js'), 'utf8');
  const re = /res\.status\((\d+)\)\.json\(\{\s*ok:\s*false,\s*error:\s*'weekend_only',\s*item:\s*weekendBad\.violation,\s*message:\s*weekendBad\.message\s*\}\)/g;
  return [...src.matchAll(re)].map((m) => ({ status: Number(m[1]) }));
}

// → { status, json } exactly as the order handlers answer when `name` (a cart line's dish name) is weekend-only on a weekday
export function weekendRefusal(name, restaurantId = 'x_pizza') {
  if (WEEKEND_MAYBE.has(MP.hnDayFromMs(WEEKDAY_MS))) throw new Error('weekend-refusal: the fixed day is not a weekday');
  const line = { name, qty: 1 };
  const tables = CT.codeTables(restaurantId);
  const known = new Set([MP.itemPricingKey(line, restaurantId, MP.keyModeOfTables(tables))]);
  const v = MP.weekendRefusal([line], restaurantId, WEEKDAY_MS, known, tables, null);
  if (!v || typeof v.violation !== 'string' || !v.violation || typeof v.message !== 'string') throw new Error(`weekend-refusal: the real gate did not refuse «${name}» (${JSON.stringify(v)})`);
  const lits = weekendLiterals();
  if (lits.length !== 2 || lits.some((l) => l.status !== lits[0].status)) throw new Error(`weekend-refusal: index.js's two weekend_only literals moved (${JSON.stringify(lits)}) — re-pin this reader`);
  return { status: lits[0].status, json: { ok: false, error: 'weekend_only', item: v.violation, message: v.message } };
}
const WEEKEND_MAYBE = new Set([5, 6, 0]);
