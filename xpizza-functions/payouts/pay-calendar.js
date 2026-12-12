'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL §2.11; r2 §2.8 O-1) — the ONE pay-day rule, PURE. A committed week W is paid on the first Friday,
// Honduras time (UTC−6, no daylight saving), that starts STRICTLY after W's end. The weekday is ONE constant.
const DL = require('../driver-ledger/ledger-core');

const PAY_WEEKDAY = 5;                 // Friday (Date#getUTCDay numbering, applied to Honduras local time)
const HN_OFFSET_MS = DL.HN_OFFSET_MS;  // the ledger's own Honduras offset (one source)
const DAY_MS = 86400000;

// the Honduras-local calendar date (YYYY-MM-DD) of an instant
const hnDate = (ms) => new Date(ms - HN_OFFSET_MS).toISOString().slice(0, 10);

// W ⇒ 'YYYY-MM-DD', the HN date of the first Friday whose local midnight is strictly after W.end
function payOn(week) {
  const end = DL.weekBounds(week).end;
  const localMidnight = (ms) => { const l = ms - HN_OFFSET_MS; return l - (((l % DAY_MS) + DAY_MS) % DAY_MS) + HN_OFFSET_MS; };
  let day = localMidnight(end);
  if (day <= end) day += DAY_MS;       // strictly after the end instant
  for (let i = 0; i < 8; i++, day += DAY_MS) if (new Date(day - HN_OFFSET_MS).getUTCDay() === PAY_WEEKDAY) return hnDate(day);
  throw new Error('pay-calendar: no Friday found');   // unreachable (7 consecutive days contain a Friday)
}

module.exports = { PAY_WEEKDAY, payOn, hnDate };
