// CONTRACT FAKE — PINNED to 3a's S10 FINAL (61f0e8c7b, payouts/dispute-core.js): NOT a production writer (rule 29). It draws the
// mockup's sample data (several brands, the drawing's order numbers and times) that one real payouts world cannot hold. It is held to
// the REAL handlers by disputas-s10-parity.test.mjs: every server state the page handles is run on BOTH (the real world built by the real
// writers) and the answers must match in keys, value types, statuses, refusal codes, queue membership and the client's reading.
// decision.by_name (3a G3 043ad5e55): an admin decision stores the decider's display name from the token's `name` claim through the
// server's ONE rule (admin/endpoint displayName, imported — never a copy); no usable claim / an SLA award ⇒ none ⇒ by_name null
// («Sherpa»). users[uid].name is that token claim; the parity cells hold the stored and served name to the REAL decide.
//
// Not laxer than the brief: Sherpa-admin gate; the independence predicate at READ (can_decide) AND at submit (403 not_independent);
// strict decide body (G5); a code outside the outcome's set ⇒ 400; the note as S10 noteOf takes it (trimmed; a control character — a line
// break included — or > 500 ⇒ 400; blank ⇒ null); one decision per dispute (409 already_decided);
// past decide_by ⇒ 409 expired; init not done ⇒ 409 not_initialized; no uid ever leaves the fake. The refusal ORDER is S10 FINAL's
// decideDisputeCore: body (400) → independence (403, before the row is read) → a PENDING row's money (409 money_unverified) → then, in the
// transaction: 404 not_found → already_decided → not_initialized → expired.
//
// The wire (onRequest + Bearer):
//   GET  getDisputes?view=pending|review|resolved[&cursor]  → { view, rows: Row[], next_cursor }     ≤ 50 rows
//   GET  getDisputes?view=nav                               → { has_pending, urgent }
//   GET  getDisputeEvidence?dispute_id=<64-hex>             → { dispute, charge, timeline, tickets, truncated, driver_first_name,
//                                                              previous_first_names, previous_truncated, photo, photo_missing, delivery_photo,
//                                                              delivery_photo_note, can_decide }
//   POST decideDispute { dispute_id, outcome, code, note? } → { dispute_id, state, decided_at }
// Row = { dispute_id, payee, order_id, order_ref, order_no: number|null, rid, brand_name|null, branch_name|null, amount_cents, state, eligibility, review_since|null,
//         init_done, opened_at, decide_by, decided_at, code }            (G1; init_done: Codex #710 P2 — an INCOMPLETE or HELD open is in the
//         REVIEW queue with init_done false, no deadline yet, until its completion moves an ok one to «Pendientes»)
// Cursor = `${value}_${dispute_id}` (the queue's own key, then the id), as S10 FINAL writes it; anything else ⇒ 400.
// G9 (advisor 12-05, brief r2): an UNVERIFIED charge ⇒ 409 money_unverified (its own code; the client shows the G10 notice for it too).
const PAGE = 50, URGENT_MS = 6 * 3600e3, RESOLVED_MS = 30 * 86400e3;
const CURSOR = /^(\d{1,16})_([0-9a-f]{64})$/;
const WON = ['evidence_supports_restaurant', 'customer_unresponsive', 'other_won'];
const LOST = ['missing_item_confirmed', 'quality_issue_confirmed', 'other_lost'];
const HEX64 = /^[0-9a-f]{64}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const no = (status, error) => ({ status, body: { error } });
// S10 FINAL noteOf (dispute-core.js): undefined ⇒ refused (400); the stored note is the trimmed one, blank ⇒ null
const NOTE_MAX = 500, CTRL = /[\u0000-\u001f\u007f]/;
const noteOf = (x) => { if (x === undefined || x === null) return null; if (typeof x !== 'string') return undefined; const s = x.trim(); if (CTRL.test(s) || s.length > NOTE_MAX) return undefined; return s || null; };
const yes = (body) => ({ status: 200, body });

import { createRequire } from 'node:module';
const { displayName } = createRequire(import.meta.url)('../xpizza-functions/admin/endpoint.js');   // G3: the server's ONE display-name rule

export function makeDisputesFake({ now = () => Date.UTC(2026, 11, 2, 17, 22) } = {}) {
  // uid → { admin, driver, name? (the verified token's name claim; absent = none) }; a read failure of the driver records is { driver: 'unreadable' }
  const st = { uid: 'uAdmin', users: new Map([['uAdmin', { admin: true, driver: false }]]), disputes: new Map(), calls: [] };
  let seq = 0;
  const id = () => (++seq).toString(16).padStart(64, '0');

  // seed(d): every field the server owns; defaults are an eligible, pending, fully-evidenced dispute
  function seed(d = {}) {
    const opened = d.opened_at ?? now() - 3600e3;
    const did = d.dispute_id || id();
    // the server answers order_ref = the order's id (dispute-core / pagos-core): ONE fixture literal seeds both fields, so the fake's
    // order_ref is its own stored field and never a projection of order_id (held equal by the S10 parity cells)
    const ord = d.order_id || `ord_${seq}`;
    const x = {
      dispute_id: did, payee: d.payee || 'brand_a', order_id: ord, order_ref: ord, order_no: d.order_no !== undefined ? d.order_no : 500 + seq,
      rid: d.rid || 'rid_a', brand_name: d.brand_name !== undefined ? d.brand_name : 'Brasa Norte', branch_name: d.branch_name !== undefined ? d.branch_name : 'Altara', amount_cents: d.amount_cents ?? 42000,
      state: d.state || 'pending', eligibility: d.eligibility || 'ok', reason_code: d.reason_code || 'delivered_complete', note: d.note ?? null,
      opened_at: opened, opened_role: d.opened_role || 'owner', init_done: d.init_done ?? true, held_conflict: d.held_conflict ?? false, post: d.post || 'ok',
      // S10 FINAL: the deadline exists only once an ok dispute is COMPLETE (completeTx); a review or incomplete one has none
      decide_by: d.decide_by !== undefined ? d.decide_by : (d.eligibility === 'review' || d.init_done === false ? null : opened + 48 * 3600e3),
      decision: d.decision || null, posted_at: d.posted_at ?? null,
      charge: d.charge || { verified: true, amount_cents: d.amount_cents ?? 42000, statement_cents: -(d.amount_cents ?? 42000), week_id: '2026-W48',
        week_from: Date.UTC(2026, 10, 23, 6), week_to: Date.UTC(2026, 10, 30, 6), committed_at: opened - 4 * 86400e3 },   // week_to: [from, to) as payouts weekBounds returns it (end = next Monday 00:00 HN)
      timeline: d.timeline || {}, tickets: d.tickets || [], driver: d.driver === undefined ? 'Carlos' : d.driver, previous: d.previous || [],
      review_since: d.review_since !== undefined ? d.review_since : (d.eligibility === 'review' || d.init_done === false ? opened : null), photo: d.photo === undefined ? null : d.photo, photo_missing: d.photo_missing ?? false,
    };
    st.disputes.set(x.dispute_id, x);
    return x.dispute_id;
  }

  const stamp = (uid) => { const by_name = displayName({ name: (st.users.get(uid) || {}).name }); return by_name ? { by_name } : {}; };   // G3 decideTx
  const gate = () => { const u = st.users.get(st.uid); return u && u.admin === true; };
  // r2 §6: can_decide = independent (a driver record OR an unreadable check ⇒ not) AND the money verifies; it does NOT look at state,
  // init or the deadline (the client hides the controls for those itself)
  const independent = () => { const u = st.users.get(st.uid); return !!u && u.driver === false; };
  const decidable = (x) => independent() && x.charge.verified === true;
  const isSla = (x) => !!x.decision && x.decision.by === 'sla_expired';
  // the queue an undecided dispute is in (S10 FINAL indexes: pending_by only on a COMPLETE ok one; review_since on a review or incomplete one)
  const inPending = (x) => x.state === 'pending' && x.eligibility === 'ok' && x.init_done === true;
  const inReview = (x) => x.state === 'pending' && (x.eligibility === 'review' || x.init_done !== true);
  const row = (x) => ({ dispute_id: x.dispute_id, payee: x.payee, order_id: x.order_id, order_ref: x.order_ref, order_no: x.order_no, rid: x.rid,
    brand_name: x.brand_name, branch_name: x.branch_name, amount_cents: x.amount_cents, state: x.state, eligibility: x.eligibility,
    review_since: inReview(x) ? x.review_since : null, init_done: x.init_done === true,
    opened_at: x.opened_at, decide_by: inPending(x) || x.decision ? x.decide_by : null, decided_at: x.decision ? x.decision.at : null, code: x.decision ? x.decision.code : null });

  // S10 FINAL getDisputesCore: (key value, id) order — oldest first for pending / review, newest first for resolved; the cursor is the
  // last row's `${value}_${id}` and the next page is strictly after it (pending / review) or strictly before it (resolved)
  function list(view, cursor) {
    let cur = null;
    if (cursor !== undefined) { const m = typeof cursor === 'string' && CURSOR.exec(cursor); if (!m) return no(400, 'bad_request'); cur = { v: Number(m[1]), k: m[2] }; }
    const all = [...st.disputes.values()];
    const val = view === 'pending' ? (x) => x.decide_by : view === 'review' ? (x) => x.review_since : (x) => x.decision.at;
    const cmp = (a, b) => val(a) - val(b) || (a.dispute_id < b.dispute_id ? -1 : a.dispute_id > b.dispute_id ? 1 : 0);
    const after = (x) => !cur || val(x) > cur.v || (val(x) === cur.v && x.dispute_id > cur.k);
    let rows;
    if (view === 'pending') rows = all.filter(inPending).sort(cmp).filter(after);
    else if (view === 'review') rows = all.filter(inReview).sort(cmp).filter(after);
    else rows = all.filter((x) => x.decision && x.decision.at >= now() - RESOLVED_MS).sort(cmp).reverse().filter((x) => !cur || !after(x) && !(val(x) === cur.v && x.dispute_id === cur.k));
    const page = rows.slice(0, PAGE), last = page[page.length - 1];
    return yes({ view, rows: page.map(row), next_cursor: rows.length > PAGE && last ? `${val(last)}_${last.dispute_id}` : null });
  }

  function evidence(dispute_id) {
    if (typeof dispute_id !== 'string' || !HEX64.test(dispute_id)) return no(400, 'bad_request');
    const x = st.disputes.get(dispute_id);
    if (!x) return no(404, 'not_found');
    const c = x.charge.verified ? { ...x.charge } : { verified: false, amount_cents: x.charge.amount_cents, week_id: x.charge.week_id, week_from: x.charge.week_from, week_to: x.charge.week_to };
    return yes({
      dispute: { dispute_id: x.dispute_id, payee: x.payee, order_id: x.order_id, order_ref: x.order_ref, order_no: x.order_no, rid: x.rid,
        brand_name: x.brand_name, branch_name: x.branch_name, order_at: Number.isSafeInteger(x.timeline.new_at) ? x.timeline.new_at : null,
        amount_cents: x.amount_cents, state: x.state, eligibility: x.eligibility, reason_code: x.reason_code, note: x.note,
        opened_at: x.opened_at, opened_role: x.opened_role, decide_by: inPending(x) || x.decision ? x.decide_by : null, init_done: x.init_done === true,
        decision: x.decision ? { by_sla: isSla(x), at: x.decision.at, code: x.decision.code, note: x.decision.note ?? null, by_name: typeof x.decision.by_name === 'string' ? x.decision.by_name : null } : null,   // by_name: S10 FINAL answers null for every decision (3a G3 pending)
        posted_at: x.posted_at, held_conflict: x.held_conflict },
      charge: c,
      timeline: Object.fromEntries(Object.entries(x.timeline).filter(([, v]) => Number.isSafeInteger(v))),
      tickets: x.tickets.slice(0, 5).map((t, i) => ({ ticket_id: t.ticket_id || `t${i}`, reason: t.reason ?? null, text: t.text ?? null, created_at: t.created_at ?? null })),
      truncated: x.tickets.length > 5,
      driver_first_name: x.driver,                               // G7: null = no delivery stamp; «Repartidor» = stamped but unresolved
      previous_first_names: x.previous.slice(0, 20),             // G6
      previous_truncated: x.previous.length > 20,
      photo: x.photo ? { url: x.photo.url, type: x.photo.type || 'image/jpeg', uploaded_at: Number.isSafeInteger(x.photo.uploaded_at) ? x.photo.uploaded_at : null } : null,   // G4
      photo_missing: x.photo_missing,
      delivery_photo: null, delivery_photo_note: 'Sin foto de entrega (aún no disponible)',
      can_decide: decidable(x),
    });
  }

  function decide(body) {
    if (!isObj(body) || Object.keys(body).some((k) => !['dispute_id', 'outcome', 'code', 'note'].includes(k))) return no(400, 'bad_request');   // G5
    const { dispute_id, outcome, code, note } = body;
    if (typeof dispute_id !== 'string' || !HEX64.test(dispute_id)) return no(400, 'bad_request');
    const set = outcome === 'won' ? WON : outcome === 'lost' ? LOST : null;
    if (!set || !set.includes(code)) return no(400, 'bad_request');
    const nt = noteOf(note);
    if (nt === undefined) return no(400, 'bad_request');
    if (!independent()) return no(403, 'not_independent');
    const x = st.disputes.get(dispute_id);
    if (x && x.state === 'pending' && x.charge.verified !== true) return no(409, 'money_unverified');   // G9: re-verified before the transaction
    if (!x) return no(404, 'not_found');
    if (x.decision) return no(409, 'already_decided');
    if (x.init_done !== true) return no(409, 'not_initialized');
    if (x.eligibility === 'ok' && !(Number.isSafeInteger(x.decide_by) && now() <= x.decide_by)) return no(409, 'expired');
    const at = now();
    x.state = outcome; x.decision = { by: st.uid, ...stamp(st.uid), at, code, note: nt };
    if (outcome === 'won') post(x, at);   // S10 FINAL: a won decision posts its credit (best effort in the decide; the sweep is the guarantee)
    return yes({ dispute_id, state: outcome, decided_at: at });
  }

  // S10 postOne: a won decision posts its credit at that instant; a CONFLICTING op on its id ⇒ held_conflict, never posted; a lost op
  // write ⇒ DEFERRED (posted_at null) until the worker's next run posts it (postLater)
  const post = (x, at) => { if (x.post === 'conflict') x.held_conflict = true; else if (x.post !== 'defer') x.posted_at = at; };
  function postLater(dispute_id) { const x = st.disputes.get(dispute_id); x.post = 'ok'; post(x, now()); }
  // the worker's SLA award (cells use it to reach «Vencida»): decided and posted at the worker's ACTUAL instant (S10 decideTx + postOne
  // stamp clock()); only the credit's recognized_at is the deadline, and the fake draws no credit
  function expire(dispute_id, at = now()) { const x = st.disputes.get(dispute_id); x.state = 'won'; x.decision = { by: 'sla_expired', at, code: 'sla_expired', note: null }; post(x, at); }
  // r2 §5: at the deadline the worker finds the money unverified ⇒ the dispute MOVES to review (no award, decide_by removed)
  function slaToReview(dispute_id) { const x = st.disputes.get(dispute_id); x.eligibility = 'review'; x.decide_by = null; x.review_since = now(); }
  // another admin decides first (the race loser's 409 already_decided)
  function decideAs(uid, dispute_id, outcome, code, note = null) { const x = st.disputes.get(dispute_id); x.state = outcome; x.decision = { by: uid, ...stamp(uid), at: now(), code, note }; }

  async function call(fn, { method = 'GET', params = {}, body } = {}) {
    st.calls.push({ fn, method, params: { ...params }, body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)) });
    if (!gate()) return no(403, 'not_authorized');
    if (fn === 'getDisputes') {
      if (method !== 'GET') return no(405, 'method_not_allowed');
      const v = params.view;
      if (v === 'nav') {   // S10 FINAL: has_pending = any row in either queue; urgent = a «Pendientes» deadline within 6 h
        const all = [...st.disputes.values()];
        return yes({ has_pending: all.some((x) => inPending(x) || inReview(x)), urgent: all.some((x) => inPending(x) && x.decide_by < now() + URGENT_MS) });
      }
      if (!['pending', 'review', 'resolved'].includes(v)) return no(400, 'bad_request');
      return list(v, params.cursor);
    }
    if (fn === 'getDisputeEvidence') return method !== 'GET' ? no(405, 'method_not_allowed') : evidence(params.dispute_id);
    if (fn === 'decideDispute') return method !== 'POST' ? no(405, 'method_not_allowed') : decide(body);
    return no(404, 'not_found');
  }

  return { st, seed, call, expire, postLater, slaToReview, decideAs, users: st.users, as(uid) { st.uid = uid; } };
}
