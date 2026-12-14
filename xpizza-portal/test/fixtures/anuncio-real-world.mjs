// Portal «Anuncio» — 3a's REAL world at the pinned ref, shared by the logic cells (anuncio-freeweek.test.mjs) and the drawing cells
// (marketing-anuncio.test.mjs): one source for the pin, the world builders and the fetch → real-core wire.
import assert from 'node:assert/strict';
import { getAnuncioWeeksRaw, anuncioBookRaw, anuncioCancelRaw, getMarketingRaw } from '../../api.js';
import { s4Snapshot } from '../../real-backend.mjs';

export const FW_REF = 'a4e9191a8';   // 3a merit FINAL: merit group + by_rid fence (#847) + getMarketing anuncio_price_cents (was c11865388, f4423aad5); lives under test/fixtures/: MR-ONE-WRITER's isTest rule (test/) reads it as test infra, and branches-rules.guard skips `fixtures` (its identity seed is an in-memory test write, never a Firebase client)
export const rq = s4Snapshot(FW_REF);
export const AM = rq('./marketing/anuncio-model');
export const A = rq('./marketing/anuncio-core');
const { getMarketingCore } = rq('./marketing/offers-core');
export const SEED = rq('./test/_merit-seed');
export const { at, OWNER, OTHER, verifyIdToken, world, rated, produce } = rq('./test/_anuncio-world');
const { setMeritConfigCore } = rq('./merit/config-admin');

// ── the real world ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const T0 = at('2026-12-02', 12);                  // Wed 2 Dec 2026, noon HN: sellable W2026-12-07 … (Q4 → Q1)
export const W1 = 'W2026-12-07'; export const W2 = 'W2026-12-14';
export const RID = 'tb_sur';
let MERIT = null;
async function meritDoc() {
  if (!MERIT) { const w = await SEED.world(); await SEED.nightly(w, SEED.hn(2026, 12, 2, 5, 30)); MERIT = JSON.parse(JSON.stringify(w.rtdb.get(`merit/current/by_rid/${SEED.RID}`))); }
  return MERIT;
}
// 3a's freeWorld (anuncio-free-week.test.js), the same real writers: an eligible tb_sur with the real nightly's Cumbre doc + the config
export async function freeWorld({ doc = true } = {}) {
  const db = await world();
  await rated(db, RID, '2026-11-20', Array(11).fill(5)); await produce(db, RID, at('2026-11-21', 4.5));
  await rated(db, 'zt_uno', '2026-11-20', Array(11).fill(5)); await produce(db, 'zt_uno', at('2026-11-21', 4.5));
  db.set(`restaurants/${RID}/identity/onboarded_at`, '2026-10-01');
  if (doc) { const d = await meritDoc(); assert.equal(d.level, 'cumbre', 'premise: the nightly published Cumbre'); db.set(`merit/current/by_rid/${RID}`, d); }
  db.set('platform_admins/uAdmin', true);
  const cfg = SEED.APPROVED;
  const r = await setMeritConfigCore({ db, verifyIdToken: async () => ({ uid: 'uAdmin' }) },
    { method: 'POST', body: { expected_version: cfg.version - 1, config: cfg }, get: (h) => (h.toLowerCase() === 'authorization' ? 'Bearer a' : undefined) });
  assert.equal(r.status, 200, `premise: merit config ${JSON.stringify(r.body)}`);
  return db;
}
const CORES = { getAnuncioWeeks: A.getAnuncioWeeksCore, anuncioBook: A.anuncioBookCore, anuncioCancel: A.anuncioCancelCore, getMarketing: getMarketingCore };
// the portal's request, unchanged, into the real core; `drop` loses the NEXT answer of a function after the core ran (a lost ack)
export function wire(db, rid = RID, uid = OWNER) {
  const calls = []; const drop = new Set();
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url)); const fn = u.pathname.split('/').pop();
    const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : undefined;
    const auth = opts.headers && opts.headers.Authorization;
    calls.push({ fn, body });
    const out = await CORES[fn]({ db, verifyIdToken, now: () => T0 }, { method: opts.method, query: Object.fromEntries(u.searchParams), body, get: (h) => (h === 'authorization' ? auth : undefined) });
    if (drop.has(fn)) { drop.delete(fn); throw new TypeError('Failed to fetch'); }
    const text = JSON.stringify(out.body);
    return { status: out.status, ok: out.status >= 200 && out.status < 300, json: async () => JSON.parse(text) };
  };
  const token = async () => `t-${uid}`;
  return {
    calls, drop,
    weeks: () => getAnuncioWeeksRaw({ rid, token }),
    book: (attempt) => anuncioBookRaw({ rid, week: attempt.week, free: attempt.free, bookingId: attempt.booking_id, token }),
    cancel: (bookingId) => anuncioCancelRaw({ rid, bookingId, token }),
    marketing: () => getMarketingRaw({ rid, token }),
  };
}
