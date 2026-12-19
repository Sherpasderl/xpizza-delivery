// TEST-ONLY: the server's 400 weekend_only refusal, from the REAL writers (rule 29), PROVISIONAL until 5f B12b FINAL.
//  - `item` = menu-pricing.js weekendOnlyViolation itself, judging the dish on a weekday (Honduras wall clock);
//  - the body's shape and `message` = read from BOTH order handlers' literal in index.js (createOrder + chargeOnlineOrder), which must
//    agree. B12b §2.4 changes only `message` («{Plato} solo se vende viernes, sábado y domingo.», built on the server); status, `error`
//    and `item` stay. The app never reads `message` (it builds the sentence from its own menu), so the re-pin at B12b FINAL is a
//    mechanical refresh of this reader, not a behaviour change.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const FN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'xpizza-functions');
const MP = createRequire(import.meta.url)(join(FN, 'menu-pricing.js'));
const WEEKDAY_MS = Date.UTC(2026, 11, 16, 18);   // Wednesday 16 Dec 2026, 12:00 in Honduras (UTC−6)

// every literal `res.status(400).json({ ok: false, error: 'weekend_only', item: weekendBad, message: '…' })` in index.js
export function weekendLiterals() {
  const src = readFileSync(join(FN, 'index.js'), 'utf8');
  const re = /res\.status\((\d+)\)\.json\(\{\s*ok:\s*false,\s*error:\s*'weekend_only',\s*item:\s*weekendBad,\s*message:\s*'([^']*)'\s*\}\)/g;
  return [...src.matchAll(re)].map((m) => ({ status: Number(m[1]), message: m[2] }));
}

// → { status, json } exactly as the order handlers answer when `name` (a cart line's dish name) is weekend-only on a weekday
export function weekendRefusal(name, restaurantId = 'x_pizza') {
  if (WEEKEND_MAYBE.has(MP.hnDayFromMs(WEEKDAY_MS))) throw new Error('weekend-refusal: the fixed day is not a weekday');
  const line = { name, qty: 1 };
  const item = MP.weekendOnlyViolation([line], restaurantId, WEEKDAY_MS, new Set([MP.itemPricingKey(line, restaurantId)]));
  if (typeof item !== 'string' || !item) throw new Error(`weekend-refusal: the real gate did not refuse «${name}»`);
  const lits = weekendLiterals();
  if (lits.length !== 2 || lits.some((l) => l.status !== lits[0].status || l.message !== lits[0].message)) throw new Error(`weekend-refusal: index.js's two weekend_only literals moved (${JSON.stringify(lits)}) — re-pin this reader`);
  return { status: lits[0].status, json: { ok: false, error: 'weekend_only', item, message: lits[0].message } };
}
const WEEKEND_MAYBE = new Set([5, 6, 0]);
