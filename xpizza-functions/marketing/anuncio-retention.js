'use strict';
// PLAN-anuncio-ledger r5 §3.5 (build step 7) — which OLD bookings are KNOWN-TERMINAL, so the booking prune may remove them. Lazy-loaded by
// marketing/anuncio-core.js only when a prune candidate exists (a well-formed record whose week ended more than 26 weeks ago). Every fact
// read here is immutable once true (a final publication, a deleted work item, a cleared slot / claim name), so a read BEFORE the bookings
// transaction stays true inside it. A failed read ⇒ not terminal (never pruned on doubt). Requires ONLY the pure ledger/anuncio-paths.js:
// the isolated marketing group never loads the ledger graph (portal/p2a-split.test.js).
//   cancelled ⇒ terminal when no slot or claim names it (cleanup done)
//   reserved  ⇒ terminal when its publication EXISTS and no work item names it: a publication is written only through the validated
//               create-once winner transaction (anuncio-publication.js propose) from a committed decision, and the producer deletes the
//               work item only once the money is terminal (the op exists, or `closed`); a malformed publication stops the producer with
//               its item open — so a publication with NO work item proves the op (one check, never stacked)
//   both      ⇒ no work item and no source hold names it or its week
const K = require('../ledger/anuncio-paths');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const names = (v, id) => isObj(v) && v.booking_id === id;

async function terminal(db, rid, id, b) {
  const [work, hold] = await Promise.all([val(db, `${K.WORK}/${id}`), val(db, `${K.SRC}/${b.week}`)]);
  if (work !== null || hold !== null) return false;
  if (b.state === 'cancelled') {
    const q = isObj(b.comp) && typeof b.comp.quarter === 'string' ? b.comp.quarter : null;
    const [slot, claim] = await Promise.all([val(db, `anuncio_slots/${b.week}`), q ? val(db, `anuncio_free_claims/${rid}/${q}`) : null]);
    return !names(slot, id) && !names(claim, id);
  }
  return (await val(db, `${K.PUB}/${id}`)) !== null;
}

/* the known-terminal subset of `ids` (each a well-formed candidate in `all`) → Set */
async function terminalIds(db, rid, all, ids) {
  const out = new Set();
  await Promise.all(ids.map(async (id) => { try { if (await terminal(db, rid, id, all[id])) out.add(id); } catch (_) { /* doubt ⇒ kept */ } }));
  return out;
}

module.exports = { terminalIds };
