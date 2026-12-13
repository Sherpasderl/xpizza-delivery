'use strict';
// PLAN-anuncio-ledger r5 §3.5 (build step 7) — which OLD bookings are KNOWN-TERMINAL, so the booking prune may remove them. Lazy-loaded by
// marketing/anuncio-core.js only when a prune candidate exists (a well-formed record whose week ended more than 26 weeks ago). Codex #821:
// ONLY facts that can never regress, so any combination of reads is coherent and a read BEFORE the bookings transaction stays true inside
// it (never an ABSENCE that a later writer can fill — a work item, a hold). A failed read ⇒ not terminal (never pruned on doubt).
//   cancelled ⇒ terminal when no slot or claim names it (cleanup done; a cancelled id is never named again). The producer settles a
//               cancelled booking from its ONE read, never a work item (ledger/anuncio-producer.js decideWeek), so nothing re-reads it
//   reserved  ⇒ terminal when its money is: the publication is `closed` (create-once; forbids any op, forever), or its charge op EXISTS
//               (create-once, never deleted; posted only from a posted publication). From there the producer finishes any open item from the committed decision +
//               publication, never the booking
// Requires ONLY ledger/anuncio-paths.js (node names) and ledger/op-id.js (the op id, built-in crypto): the isolated marketing group never
// loads the ledger graph (portal/p2a-split.test.js).
const K = require('../ledger/anuncio-paths');
const { idOf } = require('../ledger/op-id');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
const names = (v, id) => isObj(v) && v.booking_id === id;

async function terminal(db, rid, id, b) {
  if (b.state === 'cancelled') {
    const q = isObj(b.comp) && typeof b.comp.quarter === 'string' ? b.comp.quarter : null;
    const [slot, claim] = await Promise.all([val(db, `anuncio_slots/${b.week}`), q ? val(db, `anuncio_free_claims/${rid}/${q}`) : null]);
    return !names(slot, id) && !names(claim, id);
  }
  const pub = await val(db, `${K.PUB}/${id}`);
  if (isObj(pub) && pub.state === 'closed') return true;
  return (await val(db, `${K.OPS}/${idOf(K.CHARGE_FAMILY, id)}`)) !== null;
}

/* the known-terminal subset of `ids` (each a well-formed candidate in `all`) → Set */
async function terminalIds(db, rid, all, ids) {
  const out = new Set();
  await Promise.all(ids.map(async (id) => { try { if (await terminal(db, rid, id, all[id])) out.add(id); } catch (_) { /* doubt ⇒ kept */ } }));
  return out;
}

module.exports = { terminalIds };
