'use strict';
// PLAN-anuncio-ledger r5 — the Anuncio ledger NODE NAMES, in ONE module with no requires and no I/O. Shared by the producer side
// (anuncio-publication / anuncio-producer) and the booking side's retention (marketing/anuncio-retention.js), so the isolated marketing group never loads the ledger graph (portal/p2a-split.test.js closure).
const ROOT = 'ledger/payout';
const PUB = `${ROOT}/anuncio_publication`;
const WORK = `${ROOT}/anuncio_work`;
const REFUND_WORK = `${ROOT}/anuncio_refund_work`;   // the refund repair items: their OWN node, so no charge writer can ever reach one (Codex #826)
const DECISIONS = `${ROOT}/anuncio_decisions`;
const REFUNDS = `${ROOT}/anuncio_refunds`;      // the owner's create-once refund approvals { booking_id, owner_decision_id, reason, approved_at }
const SRC = `${ROOT}/anuncio_source_holds`;     // a closed week whose source could not be read ⇒ one hold per week
const OPS = 'ledger/ops';                        // = ledger/ops.js NODE (pinned equal by ledger/anuncio-retention.test.js; ops.js stays the writer)
const CHARGE_FAMILY = 'anuncio_charge';          // = ledger/anuncio-decision.js CHARGE_FAMILY (its source: it imports it from here)

module.exports = { ROOT, PUB, WORK, REFUND_WORK, DECISIONS, REFUNDS, SRC, OPS, CHARGE_FAMILY };
