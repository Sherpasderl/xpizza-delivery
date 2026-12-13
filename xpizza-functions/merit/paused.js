'use strict';
// MERIT C (PLAN-merit-server-r0 §3, §10 Q3 VERIFIED) — seconds PAUSED while the branch was OPEN, over a window. Pauses come from the
// durable order_control/{rid}/events log (appended inside txnCallback, tools/order-control-core.js:118, by EVERY pause / resume writer);
// «open» is scheduled-orders.isOpenAt (the ONE opening-hours predicate), sampled per minute. A pause runs from its event until the next
// event — or until its own to.until (a TIMED pause ends with no event) — clipped to the window. Pure.
const { isOpenAt } = require('../scheduled-orders');
const MIN = 60 * 1000;

/* pauseIntervals(events, windowEnd) → [[start, end)] sorted, from the log's {at, to: {paused, until?}} entries */
function pauseIntervals(events, windowEnd) {
  const list = Object.values(events && typeof events === 'object' ? events : {})
    .filter((e) => e && Number.isFinite(e.at) && e.to && typeof e.to.paused === 'boolean')
    .sort((a, b) => a.at - b.at || (a.version || 0) - (b.version || 0));
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    if (!e.to.paused) continue;
    const next = i + 1 < list.length ? list[i + 1].at : windowEnd;
    const until = Number.isFinite(e.to.until) ? e.to.until : Infinity;
    const end = Math.min(next, until, windowEnd);
    if (end > e.at) out.push([e.at, end]);
  }
  return out;
}

/* pausedOpenSeconds({ events, hours, from, to }) — whole minutes of [from, to) that are both paused and open, in seconds */
function pausedOpenSeconds({ events, hours, from, to }) {
  let mins = 0;
  for (const [s, e] of pauseIntervals(events, to)) {
    const a = Math.max(s, from); const b = Math.min(e, to);
    for (let t = Math.ceil(a / MIN) * MIN; t < b; t += MIN) if (isOpenAt(hours, t)) mins += 1;
  }
  return mins * 60;
}

module.exports = { pauseIntervals, pausedOpenSeconds };
