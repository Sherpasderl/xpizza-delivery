'use strict';
// PAYOUTS — a payee's COMMITTED seal-chain range, read-only (moved VERBATIM out of payouts/pagos-core.js, which re-imports it; one source,
// shared with the Anuncio publication's earliest-unsealed rule, PLAN-anuncio-ledger r5 §3.1). No write.
const DL = require('../driver-ledger/ledger-core');
const ROOT = 'ledger/payout';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const val = async (db, p) => (await db.ref(p).once('value')).val();
// the chain, read ENTRY BY ENTRY (Codex #599 P2): the committed weeks are contiguous [first, head] — first = live_from's week (the
// claim's firstWeek), head = the catch-up mark (ckpt_mark, set after every commit) probed forward over a lagging mark
const entryOf = async (db, payee, week) => { const e = await val(db, `${ROOT}/payees/${payee}/chain/${week}`); return isObj(e) ? e : null; };
async function rangeOf(db, payee) {
  const lf = await val(db, `${ROOT}/live_from/${payee}`);
  if (!Number.isSafeInteger(lf)) return null;
  const first = DL.weekOf(lf);
  const mark = await val(db, `${ROOT}/ckpt_mark/${payee}`);
  let head = typeof mark === 'string' && mark >= first ? mark : DL.prevWeek(first);
  while (await entryOf(db, payee, DL.nextWeek(head))) head = DL.nextWeek(head);
  return head >= first ? { first, head } : null;
}

module.exports = { entryOf, rangeOf };
