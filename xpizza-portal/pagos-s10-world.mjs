// TEST-ONLY — 3a's REAL «Pagos» reads at PIN cf9c820b6 = S10 FINAL 61f0e8c7b + pagosAccess brand_ids (Codex #757) + the NC original_number
// (4d45e7207), for the «Pagos» (U1) cells.
// The functions tree is a git-archive SNAPSHOT of that commit (real-backend.mjs s4Snapshot, approach (A), advisor 11-13): nothing is merged,
// nothing is written in any worktree. Every world comes from 3a's OWN shared test worlds (rule 4: imported, never copied):
//   test/_payouts-world.js — the S11 world (REAL order builder, completion batch, cash handoff, deriver, nightly, seal, payee map + record,
//                            roster, kitchen number; S8b's frozen sale + fiscal manifest), multiweek, the hosted card + refund writers;
//   test/_pay-helpers.js   — S7's issued (the REAL fiscal worker under an ACTIVE CAI), reserved and paid (the REAL owner CLI batch/confirm).
// The page reads each through the REAL core, exactly as api.js rawCall hands it: { status, body }, the body cloned as JSON crosses the wire.
// Never laxer than the server: there is no fake here and no field is patched in.
import assert from 'node:assert/strict';
import { s4Snapshot } from './real-backend.mjs';

export const PIN = '3039876c4';   // 3a U2 fields 1–8 FINAL (Codex #767) on the refund split 1cb32bbd9 (Codex #763) + payee-for-life 3c87d3e72 (Codex #760)
let freq = null;
// + the driver's pure completion builder (and its one import): the shared world's completion batch loads it from the repo root
const req = () => (freq || (freq = s4Snapshot(PIN, ['xpizza-driver/driver-complete.js', 'xpizza-driver/stack-validity.js'])));
export const PW = () => req()('./test/_payouts-world');
const PH = () => req()('./test/_pay-helpers');
export const DL = () => req()('./driver-ledger/ledger-core');
const SR = () => req()('./ledger/seal-run');

const CORE = { pagosAccess: 'pagosAccessCore', getPagos: 'getPagosCore', getStatement: 'getStatementCore', getStatementOrders: 'getStatementOrdersCore',
  getPagosOrder: 'getPagosOrderCore', getFiscalDoc: 'getFiscalDocCore' };
const clone = (v) => JSON.parse(JSON.stringify(v));

// the portal's transport for these cores: (world, fn, query, uid) ⇒ { status, body } | null (not a Pagos read)
export async function callIn(w, fn, query, who) {
  if (DCORE[fn]) return dCall(w, fn, query, who);
  if (!CORE[fn]) return null;
  const r = await PW().call(w.db, w.c, CORE[fn], who, query);
  return { status: r.status, body: clone(r.body) };
}
// U2: the merchant's dispute cores (S10 payouts/dispute-core.js), with the SAME deps 3a's dispute.test.js gives them. GET reads the query;
// POST sends it as the JSON body the endpoint checks key by key.
const DCORE = { getDisputeMine: ['getDisputeMineCore', 'GET'], openDispute: ['openDisputeCore', 'POST'], disputePhotoStart: ['disputePhotoStartCore', 'POST'] };
// the evidence store: an IN-MEMORY bucket with production's adapter semantics (dispute-photo.js makeGcsStore: stat ⇒ { generation } | null,
// read AT a generation, del with ifGenerationMatch ⇒ deleted | missing | mismatch). signPut answers the PATH-STYLE V4 URL production's
// signer builds (virtualHostedStyle false ⇒ storage.googleapis.com/{bucket}/{object}). Codex #761-3: a photo the page PUTs is STORED, so
// the REAL bind sniffs its REAL bytes — success is proven, not assumed. Cleared per charge world.
export const BUCKET = 'xpizza-delivery.firebasestorage.app';
const OBJ = new Map(); const SIGNED = new Map(); let GEN = 0;
export const STORE = {
  async stat(path) { const o = OBJ.get(path); return o ? { generation: o.generation } : null; },
  async read(path, generation) { const o = OBJ.get(path); return o && o.generation === generation ? Buffer.from(o.bytes) : null; },
  async del(path, generation) { const o = OBJ.get(path); if (!o) return 'missing'; if (o.generation !== generation) return 'mismatch'; OBJ.delete(path); return 'deleted'; },
  async signPut({ path, contentType, headers }) { SIGNED.set(path, { 'content-type': contentType, ...lower(headers) }); return `https://storage.googleapis.com/${BUCKET}/${path}?X-Goog-Signature=test`; },
  async signGet({ path }) { return `https://storage.googleapis.com/${BUCKET}/${path}?X-Goog-Signature=get`; },
  // the signed PUT landing, never laxer than GCS: only a URL this store signed; EVERY signed header sent with its signed value (else 403);
  // x-goog-if-generation-match 0 = create-only (else 412) ⇒ the HTTP status
  landPut(url, bytes, headers) {
    const u = new URL(url); const pre = `/${BUCKET}/`;
    if (u.host !== 'storage.googleapis.com' || !u.pathname.startsWith(pre)) return 404;
    const path = decodeURIComponent(u.pathname.slice(pre.length)); const want = SIGNED.get(path); const got = lower(headers);
    if (!want || Object.entries(want).some(([k, v]) => got[k] !== String(v))) return 403;
    if (want['x-goog-if-generation-match'] === '0' && OBJ.has(path)) return 412;
    OBJ.set(path, { generation: String(++GEN), bytes: Buffer.from(bytes) }); return 200;
  },
};
function lower(h) { return Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k.toLowerCase(), String(v)])); }
export const disputeDeps = (w, verifyIdToken = PW().verifyIdToken) => ({ db: w.db, verifyIdToken, now: () => w.c.t, serverClock: async () => () => w.c.t,
  checkRateLimit: async () => ({ allowed: w.rateLimited !== true }), store: STORE, log: { error() {} } });
async function dCall(w, fn, query, who) {
  const [name, method] = DCORE[fn];
  const get = (h) => (String(h).toLowerCase() === 'authorization' && who ? `Bearer ${who}` : undefined);
  const r = await req()('./payouts/dispute-core')[name](disputeDeps(w), method === 'GET' ? { method, query, get } : { method, body: query, get });
  return { status: r.status, body: clone(r.body) };
}
const wrap = (w) => ({ ...w, call: (fn, query, who) => callIn(w, fn, query, who) });

// W committed by the REAL seal (S8b on: the documents manifest, every doc pending until S8c; each stated order's frozen sale)
export const base = async (o = {}) => wrap(await PW().world(o));
// W's factura (+ NC) ISSUED by the REAL fiscal worker under an ACTIVE CAI (S8b/S8c test path)
export const issued = async () => wrap(await PH().issued());
// W reserved in a batch by the REAL owner CLI (S7), then paid by its REAL confirm
export const reserved = async () => wrap(await PH().reserved());
export const paid = async () => wrap(await PH().paid());
// W, W1, W2, W3 committed, none paid: W1's Conciliación opens with W's balance (one contributing week)
export const multiweek = async () => wrap(await PW().multiweek());
// the HELD row (O-2): W committed, W1 overdue and not committed
export async function held() {
  const w = await PW().world();
  const W1 = DL().nextWeek(w.W || PW().W);
  w.c.t = DL().weekBounds(W1).end + 24 * PW().H;
  return wrap({ ...w, W1 });
}
// a DISPUTABLE refund charge (S10): H1 paid by hosted card in W and delivered (+ its attribution), refunded in W1; W1 sealed by the REAL
// seal, whose verified bundle holds the reversal that IS the charge — as payouts/dispute.test.js dworld builds it
// o.mixed (U1 frames 2/3, refund split): H2 is ALSO paid by hosted card inside W1, so W1 holds a sale AND the refund (a mixed week)
// o.stamp false: no delivery attribution is written ⇒ the REAL §2.1 eligibility is 'review' (review_bound true, no 48 h clock)
export async function charge(o = {}) {
  OBJ.clear(); SIGNED.clear();   // #761-3: each charge world starts with an empty bucket
  const P = PW(); const { PAYEE, W, H, DAY, DRIVER } = P;
  const { writeDeliveryAttribution } = req()('./driver-attribution');
  const w = await P.world({ setup: async (db, c) => {
    await P.hostedPaid(db, c, 'H1', P.T0 + 2 * H); if (o.stamp !== false) await writeDeliveryAttribution(db, 'H1', DRIVER);
    await P.bacSeed(db, `bac_${W}`, [W], P.END + H);
  } });
  const { c, db } = w;
  const W1 = DL().nextWeek(W); const E1 = DL().weekBounds(W1).end;
  if (o.mixed) await P.hostedPaid(db, c, 'H2', DL().weekBounds(W1).start + 2 * H);
  await P.refundCard(db, c, 'H1', DL().weekBounds(W1).start + DAY + H);
  // U2 fields (3a 3039876c4), by the REAL writers 3a's own dispute.test.js field cells use:
  //   o.delivered: the order_timelines leaf the lifecycle trigger stamps (order-lifecycle timelineStampKey), at the order's own delivered_at
  //   o.ticket: a support ticket by the REAL createSupportTicketCore (guest, the order's tracking token), its id time-prefixed as production mints it
  if (o.delivered) {
    const { timelineStampKey } = req()('./order-lifecycle'); const at = db.getAt('orders/H1/delivered_at');
    assert.ok(Number.isSafeInteger(at), 'premise: the REAL order carries delivered_at');
    await db.ref(`order_timelines/H1/${timelineStampKey('delivered')}`).transaction((cur) => (cur === null ? at : undefined));
  }
  if (o.ticket) {
    const { createSupportTicketCore } = req()('./support/support-tickets'); const tok = db.getAt('orders/H1/tracking_token');
    const r = await createSupportTicketCore({ db, verifyIdToken: P.verifyIdToken, checkRateLimit: async () => ({ allowed: true }), now: () => c.t, newId: () => `${c.t.toString(36)}_a` },
      { method: 'POST', body: { order_id: 'H1', reason: o.ticket, channel: 'inapp', tracking_token: tok }, get: () => undefined });
    assert.ok(r && r.status === 200, `premise: the REAL ticket writer committed (${JSON.stringify(r && r.body).slice(0, 60)})`);
  }
  await P.bacSeed(db, `bac_${W1}`, [W1], E1 + H);
  await P.nightly(db, c, E1);
  assert.equal((await P.seal(db, c, W1, E1 + 5 * H)).outcome, 'committed', 'premise: W1 committed by the REAL seal');
  const entry = db.getAt(`${SR().ROOT}/payees/${PAYEE}/chain/${W1}`);
  const b = db.getAt(`${SR().ROOT}/bundle/${PAYEE}/${W1}/${entry.build_id}`);
  const chargeId = Object.keys(b.applications || {}).find((j) => b.applications[j].family === 'reversal' && b.applications[j].order_id === 'H1');
  assert.ok(chargeId, 'premise: the refund of H1 is a reversal in W1');
  // the REAL open by the owner (S10 openDisputeCore), for the «a dispute shows its state» cells
  // o.photo: #761-3 — reserved by the REAL disputePhotoStart, REAL PNG bytes landed under its signed headers, bound by the REAL open
  const open = async (o = {}) => {
    const DC = req()('./payouts/dispute-core');
    const get = (h) => (String(h).toLowerCase() === 'authorization' ? 'Bearer ownerX1' : undefined);
    const ids = { payee_id: PAYEE, week_id: W1, charge_id: chargeId };
    let photo = {};
    if (o.photo) {
      const bytes = Buffer.alloc(1200); Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).copy(bytes);
      const st = await DC.disputePhotoStartCore(disputeDeps(w), { method: 'POST', body: { ...ids, op_id: 'op_world_photo1', contentType: 'image/png', bytes: bytes.length }, get });
      assert.equal(st.status, 200, `premise: photo reserved ${JSON.stringify(st.body)}`);
      assert.equal(STORE.landPut(st.body.url, bytes, st.body.headers), 200, 'premise: the bytes landed');
      photo = { photo_upload_id: st.body.upload_id };
    }
    const r = await DC.openDisputeCore(disputeDeps(w), { method: 'POST', body: { ...ids, reason_code: 'delivered_complete', ...(o.note ? { note: o.note } : {}), ...photo }, get });
    assert.equal(r.status, 200, `premise: opened ${JSON.stringify(r.body)}`);
    return r.body.dispute_id;
  };
  // the REAL decide by an INDEPENDENT Sherpa admin (dispute.test.js admins(): a platform admin with no driver / Central record)
  const ADMIN = 'adm_indep01';
  const decide = async (id, outcome, code) => {
    const DC = req()('./payouts/dispute-core');
    db.setAt(`platform_admins/${ADMIN}`, true);
    const verifyIdToken = async (t) => (t === ADMIN ? { uid: ADMIN } : P.verifyIdToken(t));
    const r = await DC.decideDisputeCore(disputeDeps(w, verifyIdToken), { method: 'POST', body: { dispute_id: id, outcome, code }, get: (h) => (String(h).toLowerCase() === 'authorization' ? `Bearer ${ADMIN}` : undefined) });
    assert.equal(r.status, 200, `premise: decided ${JSON.stringify(r.body)}`);
  };
  // the REAL SLA worker (S10 runDisputeWorker) at an instant: past decide_by + 5 min it decides 'won' with code sla_expired
  const worker = async (at) => { c.t = at; return req()('./payouts/dispute-core').runDisputeWorker({ db, store: STORE, clock: () => c.t }); };   // dispute.test.js wdeps()
  return wrap({ ...w, W1, chargeId, open, decide, worker, committedAt: entry.committed_at });
}

export const { PAYEE, W, T0, H, DAY, ACCOUNT, PII } = (() => { const P = PW(); return { PAYEE: P.PAYEE, W: P.W, T0: P.T0, H: P.H, DAY: P.DAY, ACCOUNT: P.ACCOUNT, PII: P.PII }; })();
export const OPS = () => req()('./ledger/ops');
// P2-2 (owner 12-08: Pagos binds to the payee whose brand_ids hold the shell's brand). Composed from the shared world with 3a's REAL writers
// (tools/payout-payee-core appendMap — S2's never-retro rule: written ≥ 1 h ahead, then the clock passes it; access/roster mutateRoster).
const MAPC = () => req()('./tools/payout-payee-core');
const moveAhead = async (w, rid, payee) => { const t = w.c.t; await MAPC().appendMap(w.db, { rid, payee, from: t + 2 * PW().H }, PW().OWNER, () => w.c.t); w.c.t = t + 3 * PW().H; };
// x_pizza moved to p_other: the owner (and the manager) list TWO payees, both with brand_ids ['x_pizza'].
// LEGACY-DATA (payee-for-life, 3a 3c87d3e72, owner 12-08 «a branch never changes company»): the writer now REFUSES a second payee for a
// rid (premise below), so the move is SEEDED in the exact shape appendMap stores, at the log's next key (3a's pagos-reads.test legacyMap):
// the reader must keep treating such a log fail-closed.
const MAPN = () => req()('./ledger/payee-map');
export async function moved() {
  const w = await PW().world();
  const rids = Object.keys(w.db.getAt('restaurants') || {}); assert.equal(rids.length, 1, 'premise: the shared world has one branch');   // its rid, from the data (rule 1: no literal)
  const rid = rids[0]; const t = w.c.t; const e = { rid, payee: 'p_other', from: t + 2 * PW().H };
  await assert.rejects(MAPC().appendMap(w.db, e, PW().OWNER, () => w.c.t), /onboard_as_new_restaurant/, 'premise: the REAL writer refuses a second company for a branch');
  const M = MAPN(); w.db.setAt(`${M.NODE}/${M.nextKey(w.db.getAt(M.NODE))}`, { ...e, recorded_at: t, actor: PW().OWNER });
  w.c.t = t + 3 * PW().H;
  return wrap(w);
}
// a second brand tb (tb_centro) under p_other, owned by ownerX1: two payees, one per brand — p_other ['tb'] sorts BEFORE p_xpizza ['x_pizza']
export async function twoPayees() {
  const w = await PW().world();
  w.db.setAt('brands/tb', { name: 'TB', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } });   // 3a's PA-JOINED seed
  w.db.setAt('restaurants/tb_centro', { identity: { brand_id: 'tb', name: 'TB Centro' } });
  await req()('./access/roster').mutateRoster({ db: w.db, now: () => w.c.t }, 'tb', { kind: 'cli', operator: 'op' }, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña', email: 'd@x.hn' } });
  await moveAhead(w, 'tb_centro', 'p_other');
  return wrap(w);
}
// S7's chain (test/_pay-helpers.js): W..W3 committed AND issued under ACTIVE CAIs — W1's cancel of C1 corrects W's factura ⇒ an ISSUED NC
// that names its original; W3's cancel of D1 ⇒ a week whose obligation may be negative
export const chain = async (o = {}) => wrap(await PH().chain(o));
