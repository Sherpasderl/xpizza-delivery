'use strict';
// B5 (PLAN-5f-B5-pricing-keying r5 §2, r6 §1, r7 A1) — THE ACTIVATION GATE'S ONE NODE.
//   platform_config/pricing_meta = { live: <bool>, floor: { at } }      (server-only, beside the branch-write switch)
// live   the platform prices every restaurant from its own published pair; set once by Sherpa after the pricing migration
//        (tools/pricing-meta-live.js). Not set ⇒ no restaurant is activated.
// floor  written by the FIRST activation admitted under `live`, never removed: once it exists the platform may never be
//        rolled back to a revision that prices by a code rule — a restaurant may be live that only the pair can price.
// ADMIT and REVOKE are each ONE transaction on this ONE node, so the database orders them: an admit that committed before a
// revoke has already made `floor` durable and the revoke's own result shows it; an admit after it is refused. Nothing — no
// lease renewal, no planning, no read — can fall between the check and the stamp, because there is no separate check.
// Both ALWAYS write (an identity write when nothing changes): the Admin SDK first runs the update on its CACHED value, and
// only a write makes the SERVER's value decide. An `undefined` return would let a stale cache admit or refuse.
// This module is handed no restaurant and names none.
const NODE = 'platform_config/pricing_meta';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ⇒ true: `live` was true at commit and `floor` is durable (written now if it was absent) | false: not live, nothing changed
async function admit(db, at) {
  let admitted = false;
  const r = await db.ref(NODE).transaction((cur) => {
    admitted = isObj(cur) && cur.live === true;
    if (!admitted) return cur;                                    // identity write — refused on the server's value
    return isObj(cur.floor) ? cur : { ...cur, floor: { at } };    // create-once
  });
  return r.committed === true && admitted;
}

// ⇒ { live: false, floor: <bool> } — the node AFTER the revoke, as the database committed it. `floor: true` = an activation
// was admitted before this revoke: a rollback below this revision is refused, permanently.
async function revoke(db) {
  const r = await db.ref(NODE).transaction((cur) => ({ ...(isObj(cur) ? cur : {}), live: false }));
  if (r.committed !== true) throw new Error('pricing_meta_revoke_uncommitted');
  const v = r.snapshot.val();
  return { live: isObj(v) && v.live === true, floor: isObj(v) && isObj(v.floor) };
}

// set live (never touches floor). ⇒ { live: true, floor: <bool> }
async function setLive(db) {
  const r = await db.ref(NODE).transaction((cur) => ({ ...(isObj(cur) ? cur : {}), live: true }));
  if (r.committed !== true) throw new Error('pricing_meta_set_uncommitted');
  const v = r.snapshot.val();
  return { live: isObj(v) && v.live === true, floor: isObj(v) && isObj(v.floor) };
}

// read-only: presence only
async function read(db) {
  const v = (await db.ref(NODE).once('value')).val();
  return { live: isObj(v) && v.live === true, floor: isObj(v) && isObj(v.floor) };
}

module.exports = { NODE, admit, revoke, setLive, read };
