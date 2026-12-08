// «Disputar cargo» (U2) — the wire: api.js raw calls, the putSigned allowed-prefix argument and the CSP's disputes/ prefix (G5, advisor
// 12-08: a SECURITY-SURFACE change). Every request the portal builds is replayed into 3a's REAL core (S10 FINAL 61f0e8c7b) and every URL
// it must accept is the REAL core's own answer.
// Run: node --test xpizza-portal/disputa-api.test.mjs
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as A from './api.js';
import * as WD from './pagos-s10-world.mjs';

const DIR = dirname(fileURLToPath(import.meta.url));
const { PAYEE } = WD;
const token = async () => 'ownerX1';
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
// the portal's request, captured, then answered by the REAL core with the SAME query / body (the token is the world's own uid)
function wire(w) {
  const sent = [];
  globalThis.fetch = async (url, o) => {
    const u = new URL(url); const fn = u.pathname.split('/').pop();
    const q = Object.fromEntries(u.searchParams);
    const body = o.body ? JSON.parse(o.body) : null;
    sent.push({ fn, method: o.method, q, body, auth: o.headers.Authorization });
    const r = await w.call(fn, body || q, o.headers.Authorization.replace(/^Bearer /, ''));
    return { status: r.status, json: async () => r.body };
  };
  return sent;
}

test('[S10 REAL] getPagosOrderRaw: GET, ids in the query, the token in the header only; the REAL core answers the refund row with its charge', async () => {
  const w = await WD.charge(); const sent = wire(w);
  const r = await A.getPagosOrderRaw({ payeeId: PAYEE, weekId: w.W1, orderRef: 'H1', token });
  assert.deepEqual(sent[0], { fn: 'getPagosOrder', method: 'GET', q: { payee_id: PAYEE, week_id: w.W1, order_ref: 'H1' }, body: null, auth: 'Bearer ownerX1' });
  assert.equal(r.status, 200);
  assert.equal(r.body.adjustments.find((a) => a.kind === 'refund_charge').charge.charge_id, w.chargeId);
});

test('[S10 REAL] openDisputeRaw: POST with exactly the server\'s keys; a blank note / no photo are left out; the REAL core opens it; then getDisputeMineRaw reads it', async () => {
  const w = await WD.charge(); const sent = wire(w);
  const r = await A.openDisputeRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, reasonCode: 'delivered_complete', note: null, photoUploadId: null, token });
  assert.equal(sent[0].method, 'POST');
  assert.deepEqual(sent[0].q, {}, 'nothing in the URL');
  assert.deepEqual(sent[0].body, { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, reason_code: 'delivered_complete' });
  assert.deepEqual([r.status, r.body.state], [200, 'pending']);
  const m = await A.getDisputeMineRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, token });
  assert.deepEqual(sent[1].q, { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId });
  assert.deepEqual([m.status, m.body.reason_code], [200, 'delivered_complete']);
});

test('[S10 REAL] openDisputeRaw with a note and a photo upload id: both ride in the body under the server\'s names (G5: KEYS.open)', async () => {
  const w = await WD.charge(); const sent = wire(w);
  const up = await A.disputePhotoStartRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, opId: 'op_0000001', contentType: 'image/png', bytes: 1200, token });
  assert.deepEqual(sent[0].body, { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, op_id: 'op_0000001', contentType: 'image/png', bytes: 1200 });
  assert.equal(up.status, 200);
  const r = await A.openDisputeRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, reasonCode: 'other', note: 'Salió completo.', photoUploadId: up.body.upload_id, token });
  assert.deepEqual(sent[1].body, { payee_id: PAYEE, week_id: w.W1, charge_id: w.chargeId, reason_code: 'other', note: 'Salió completo.', photo_upload_id: up.body.upload_id });
  assert.equal(r.status, 200, 'the REAL core accepts every key');
});

// ── putSigned: an EXPLICIT allowed prefix (default uploads/) ─────────────────────────────────────────────────────────────────
function fakeXHR() {
  const log = [];
  class X { constructor() { this.upload = {}; this.status = 200; log.push(this); }
    open(m, u) { this.m = m; this.u = u; } setRequestHeader() {} send() { this.sent = true; setTimeout(() => this.onload(), 0); } abort() {} }
  return { X, log };
}
const kind = async (p) => { try { await p; return 'ok'; } catch (e) { return e.body && e.body.error; } };

test('[S10 REAL] putSigned: the dispute photo PUT (prefix disputes/) sends to the REAL disputePhotoStart URL', async () => {
  const w = await WD.charge(); wire(w);
  const up = await A.disputePhotoStartRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, opId: 'op_0000002', contentType: 'image/jpeg', bytes: 10, token });
  const { X, log } = fakeXHR();
  assert.equal(await kind(A.putSigned(up.body, { size: 10 }, { XHR: X, prefix: 'disputes/' })), 'ok');
  assert.equal(log[0].u, up.body.url);
});

test('[S10 REAL] putSigned both directions: a dish upload never goes to disputes/, a dispute photo never to uploads/; an unlisted prefix is refused', async () => {
  const w = await WD.charge(); wire(w);
  const up = await A.disputePhotoStartRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, opId: 'op_0000003', contentType: 'image/png', bytes: 10, token });
  const dispute = up.body;
  const dish = { ...dispute, url: dispute.url.replace('/disputes/', '/uploads/') };
  const { X, log } = fakeXHR();
  assert.equal(await kind(A.putSigned(dispute, { size: 10 }, { XHR: X })), 'bad_upload_target', 'the default (a dish upload) refuses the disputes/ URL');
  assert.equal(await kind(A.putSigned(dish, { size: 10 }, { XHR: X, prefix: 'disputes/' })), 'bad_upload_target', 'a dispute photo refuses the uploads/ URL');
  assert.equal(await kind(A.putSigned(dish, { size: 10 }, { XHR: X })), 'ok', 'the dish upload still goes to uploads/');
  assert.equal(await kind(A.putSigned({ ...dispute, url: dispute.url.replace('/disputes/', '/photos/') }, { size: 10 }, { XHR: X, prefix: 'photos/' })), 'bad_upload_target', 'only uploads/ and disputes/ exist');
  assert.equal(await kind(A.putSigned({ ...dispute, url: dispute.url.replace('/disputes/', '/disputesX/') }, { size: 10 }, { XHR: X, prefix: 'disputes/' })), 'bad_upload_target', 'the prefix is a whole path segment');
  assert.equal(log.filter((x) => x.sent).length, 1, 'nothing refused ever left');
});

// ── CSP (G5): exactly the disputes/ prefix, in connect-src (the PUT) and img-src (the signed thumb) ─────────────────────────────
test('[S10 REAL] CSP: connect-src and img-src admit the REAL dispute PUT / thumb URLs through exactly the disputes/ prefix, nothing wider', async () => {
  const toml = readFileSync(join(DIR, 'netlify.toml'), 'utf8');
  const csp = /Content-Security-Policy = "([^"]+)"/.exec(toml)[1];
  const dir = (name) => (csp.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${name} `)) || '').split(/\s+/).slice(1);
  const img = dir('img-src'), connect = dir('connect-src');
  const P = `https://storage.googleapis.com/${WD.BUCKET}/disputes/`;
  assert.equal(connect.filter((s) => s.includes('/disputes/')).join(), P, 'connect-src: exactly the disputes/ prefix');
  assert.equal(img.filter((s) => s.includes('/disputes/')).join(), P, 'img-src: exactly the disputes/ prefix');
  const admits = (list, url) => list.some((s) => s.endsWith('/') && url.startsWith(s));
  const w = await WD.charge(); wire(w);
  const up = await A.disputePhotoStartRaw({ payeeId: PAYEE, weekId: w.W1, chargeId: w.chargeId, opId: 'op_0000004', contentType: 'image/png', bytes: 10, token });
  assert.ok(admits(connect, up.body.url), 'the REAL signed PUT URL is admitted');
  const thumb = await WD.STORE.signGet({ path: new URL(up.body.url).pathname.split(`/${WD.BUCKET}/`)[1] });
  assert.ok(admits(img, thumb), 'the signed thumb URL is an image source');
  for (const out of [`https://${WD.BUCKET}.storage.googleapis.com/disputes/d/u`, `https://storage.googleapis.com/other-bucket/disputes/d/u`,
    `https://storage.googleapis.com/${WD.BUCKET}/disputesX/d`, `https://storage.googleapis.com/${WD.BUCKET}/dispute/d`]) {
    assert.ok(!admits(connect, out) && !admits(img, out), `outside the policy: ${out}`);
  }
});
