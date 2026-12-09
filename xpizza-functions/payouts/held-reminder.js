'use strict';
// PAYOUTS S7 §2.7 (Codex #679 P2; advisor ruling 12-05, Option A) — the DAILY owner reminder for a payout batch left CONFIRMING or HELD
// (uncertain). «Confirming, held or uncertain stays held for the owner … and keeps alerting once a day.»
//   · READ-ONLY apart from ONE create-once alert per (payee, batch, HN day) — the SAME id the confirm command writes when an op write fails
//     (pay-core unresolvedAlertId), so a day never carries two. It never touches the hold, the lease or the state: the batch's only exits
//     stay the owner's confirm / resolve-held.
//   · Discovery: the live payees, by key, from ledger/payout/live_from (shallow integer leaves, no index), PAGE keys at a time.
//     Per payee ONE read: ledger/payout/pay/{payee}/state/active.
//   · READ COST (stated): floor(N / PAGE) + 1 page reads + N state reads, N = live payees; at most MAX_PAGES pages (MAX_PAGES × PAGE payees),
//     past which the run stops and raises ONE budget alert for the day — never a silent partial pass.
//   · Never silence: an unreadable state ⇒ its own alert (payout_reminder_unreadable_{payee}_{day}); an unreadable page ⇒ one alert for the
//     day (payout_reminder_unreadable_{day}).
//   · Codes and ids only (payee id, batch id, a state / hold code): brand-agnostic, no names, amounts, banks or other PII.
const PC = require('./pay-core');
const { hnDate } = require('./pay-calendar');

const ROOT = 'ledger/payout';
const PAGE = 200;
const MAX_PAGES = 50;
const UNRESOLVED = new Set(['confirming', 'held']);

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// one page of live payee ids after `after` (exclusive), sorted ⇒ [payee]
async function pageAfter(db, after) {
  const v = after === null
    ? (await db.ref(`${ROOT}/live_from`).orderByKey().limitToFirst(PAGE).once('value')).val()
    : (await db.ref(`${ROOT}/live_from`).orderByKey().startAt(after).limitToFirst(PAGE + 1).once('value')).val();
  return Object.keys(isObj(v) ? v : {}).sort().filter((k) => k !== after).slice(0, PAGE);
}

// the alert code of an unresolved active batch: its state, plus the hold code when held
const codeOf = (a) => (a.state === 'held' && isObj(a.hold) && typeof a.hold.code === 'string' ? `held:${a.hold.code}` : a.state);

// ⇒ { outcome: 'done' | 'failed' | 'budget', payees, alerted: [payee], unreadable: [payee] }
async function runHeldReminder({ db, clock }) {
  const now = clock(); const day = hnDate(now);
  const out = { outcome: 'done', payees: 0, alerted: [], unreadable: [] };
  let after = null;
  for (let p = 0; p < MAX_PAGES; p++) {
    let keys;
    try { keys = await pageAfter(db, after); } catch (e) {
      await PC.alert(db, `payout_reminder_unreadable_${day}`, null, 'live_unreadable');
      out.outcome = 'failed'; return out;
    }
    for (const payee of keys) {
      out.payees++;
      let a;
      try { a = (await db.ref(`${PC.P(payee)}/state/active`).once('value')).val(); } catch (e) {
        await PC.alert(db, `payout_reminder_unreadable_${payee}_${day}`, payee, 'state_unreadable');
        out.unreadable.push(payee); continue;
      }
      if (isObj(a) && UNRESOLVED.has(a.state) && typeof a.batch_id === 'string') {
        await PC.alert(db, PC.unresolvedAlertId(payee, a.batch_id, now), payee, codeOf(a));
        out.alerted.push(payee);
      }
    }
    if (keys.length < PAGE) return out;
    after = keys[keys.length - 1];
  }
  await PC.alert(db, `payout_reminder_budget_${day}`, null, 'budget');
  out.outcome = 'budget'; return out;
}

module.exports = { runHeldReminder, PAGE, MAX_PAGES, UNRESOLVED };
