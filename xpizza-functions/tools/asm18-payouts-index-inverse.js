'use strict';
// asm18 (2e, PLAN-asm18-r6 §2): the test-only INVERSE of 3a's asm18 index.js lines, the two PURE INSERTIONS the payouts chain added on top of
// the deployed asm17 (b3f537c57..ace46d42b): PAYOUTS S7 payoutHeldReminder (1 line) and PAYOUTS S10 the disputes block (9 lines). They land
// AFTER g6-s1, so g6-s1's own pin (tools/g6s1-inverse.guard.test.js) peels them, after the newer S-1 layer, before its own hunks.
// Each block must occur exactly once on disk (a byte inside or a duplicate is refused); a file other than index.js passes through.
const FILES = Object.freeze(['index.js']);
const BLOCKS = Object.freeze([
 "exports.payoutHeldReminder = require('./payouts/held-reminder-function').payoutHeldReminder;   // PAYOUTS S7 §2.7: the daily held/confirming batch reminder (payouts/held-reminder-function.js)\n",
 "// PAYOUTS S10 (PLAN-payouts-s10-FINAL): the disputes endpoints + the 10-min worker (payouts/dispute-functions.js; deploy AFTER the rules)\nconst DISPUTES = require('./payouts/dispute-functions').makeDisputeHandlers({ checkRateLimit }); const DISPUTE_OPTS = require('./payouts/dispute-functions').OPTS;\nexports.openDispute = onRequest(DISPUTE_OPTS, DISPUTES.openDispute);\nexports.disputePhotoStart = onRequest(DISPUTE_OPTS, DISPUTES.disputePhotoStart);\nexports.getDisputeMine = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeMine);\nexports.decideDispute = onRequest(DISPUTE_OPTS, DISPUTES.decideDispute);\nexports.getDisputes = onRequest(DISPUTE_OPTS, DISPUTES.getDisputes);\nexports.getDisputeEvidence = onRequest(DISPUTE_OPTS, DISPUTES.getDisputeEvidence);\nexports.payoutDisputeWorker = require('./payouts/dispute-functions').payoutDisputeWorker;   // PAYOUTS S10: the disputes worker (repair, SLA, poster, photo sweep)\n"
]);
function unapplyAsm18Payouts(file, src) {
  src = require('./b5-module-inverse').peelB5(file, src);   // B5: the newest layer, peeled FIRST; safe to call again further out (tools/b5-module-inverse.js)
  if (!FILES.includes(file)) return src;
  let out = src;
  for (const b of BLOCKS) {
    const n = out.split(b).length - 1;
    if (n !== 1) throw new Error(`asm18-payouts-index-inverse: ${file}: a block occurs ${n} times (expected exactly 1)`);
    out = out.replace(b, () => '');
  }
  return out;
}
module.exports = { FILES, BLOCKS, unapplyAsm18Payouts };
