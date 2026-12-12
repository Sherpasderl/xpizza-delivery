'use strict';
// PLAN-anuncio-ledger r5 §3.5 (build step 7) — which OLD bookings are KNOWN-TERMINAL, so the booking prune may remove them. Lazy-loaded by
// marketing/anuncio-core.js only when a prune candidate exists (a well-formed record whose week ended more than 26 weeks ago). Every fact
// read here is immutable once true (a create-once decision, a final publication, an existing op, a cleared slot / claim name), so a read
// BEFORE the bookings transaction stays true inside it. A failed read ⇒ not terminal (never pruned on doubt).
//   cancelled ⇒ terminal when no slot or claim names it (cleanup done), and no work item or source hold names it or its week
//   reserved  ⇒ terminal when its publication is final: `closed`, or `posted` with its op existing (the op proves the decision), and no work
//               item or source hold names it or its week
const D = require('../ledger/anuncio-decision');
const AP = require('../ledger/anuncio-publication');
const PR = require('../ledger/anuncio-producer');
const OPS = require('../ledger/ops');
const { idOf } = require('../ledger/projector');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const names = (v, id) => isObj(v) && v.booking_id === id;

async function terminal(db, rid, id, b) {
  const [work, hold] = await Promise.all([val(db, `${AP.WORK}/${id}`), val(db, `${PR.SRC}/${b.week}`)]);
  if (work !== null || hold !== null) return false;
  if (b.state === 'cancelled') {
    const q = isObj(b.comp) && typeof b.comp.quarter === 'string' ? b.comp.quarter : null;
    const [slot, claim] = await Promise.all([val(db, `anuncio_slots/${b.week}`), q ? val(db, `anuncio_free_claims/${rid}/${q}`) : null]);
    return !names(slot, id) && !names(claim, id);
  }
  // a final publication: `closed` (no op, ever), or `posted` with its op existing — and an op exists ONLY from a committed decision + a
  // posted publication (anuncio-decision.js opFromDecision), so its existence alone proves both (one check, never stacked)
  if (AP.closedOk(await val(db, `${AP.PUB}/${id}`))) return true;
  return (await val(db, `${OPS.NODE}/${idOf(D.CHARGE_FAMILY, id)}`)) !== null;
}

/* the known-terminal subset of `ids` (each a well-formed candidate in `all`) → Set */
async function terminalIds(db, rid, all, ids) {
  const out = new Set();
  await Promise.all(ids.map(async (id) => { try { if (await terminal(db, rid, id, all[id])) out.add(id); } catch (_) { /* doubt ⇒ kept */ } }));
  return out;
}

module.exports = { terminalIds };
