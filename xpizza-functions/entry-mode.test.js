'use strict';
// entry-mode.test.js — the resolver's truth table (PLAN-5f-entry-mode-verified r0 §3 + r1 §2). PURE: the manifest is passed
// in, and the restaurants are DERIVED from it (one that has its own legacy orders deployment, one that has none), so no
// restaurant id or deployment id is written here either.
const assert = require('assert');
const { PLATFORM, PLATFORM_CONTEXT } = require('./platform-manifest');
const { resolveEntryMode, applyEntryMode, isAppGuest } = require('./entry-mode');

let n = 0;
const ok = (name) => { n += 1; console.log(`  ok ${n} - ${name}`); };

const orders = PLATFORM.sites.deployments.filter((d) => d.app === 'orders');
const formDep = orders.find((d) => d.context !== PLATFORM_CONTEXT && d.pay_return);
const appDep = orders.find((d) => d.context === PLATFORM_CONTEXT);
assert.ok(formDep && appDep, 'premise: the manifest has a legacy orders deployment and the app deployment');
const WITH_FORM = formDep.context;                       // a restaurant that has its own legacy order form
const NO_FORM = 'r3_synth_no_form';                      // a restaurant the manifest gives no orders deployment
assert.ok(!orders.some((d) => d.context === NO_FORM), 'premise: the synthetic restaurant has no orders deployment');
const WEB = { deployment: appDep.id };
const NATIVE = { deployment: PLATFORM.nativeDeployment() };
assert.ok(NATIVE.deployment && NATIVE.deployment !== WEB.deployment, 'premise: the manifest declares a native app deployment');
const FORM_HDR = { deployment: formDep.id };
const NONE = { deployment: null };
const R = (rid, body, clientHdr) => resolveEntryMode({ rid, body, clientHdr });

// ── 1. a restaurant with NO legacy form: every request is an app order, whatever the body or the headers say ──
for (const [label, body] of [['marker omitted', {}], ["marker 'direct'", { entry_mode: 'direct' }], ['marker junk', { entry_mode: 'kiosk' }], ["marker 'app'", { entry_mode: 'app' }], ['marker null', { entry_mode: null }]]) {
  for (const [hl, hdr] of [['no header', NONE], ['a form header', FORM_HDR], ['headers object absent', undefined]]) {
    assert.deepStrictEqual(R(NO_FORM, body, hdr), { mode: 'app' }, `no form · ${label} · ${hl}`);
  }
}
ok('no legacy form ⇒ app, for every body marker and every non-app header (the body is never the authority)');

// ── 2. a restaurant WITH a legacy form ──
assert.deepStrictEqual(R(WITH_FORM, {}, NONE), { mode: 'direct' });
assert.deepStrictEqual(R(WITH_FORM, {}, FORM_HDR), { mode: 'direct' });
assert.deepStrictEqual(R(WITH_FORM, { entry_mode: 'direct' }, FORM_HDR), { mode: 'direct' });
assert.deepStrictEqual(R(WITH_FORM, {}, undefined), { mode: 'direct' });
ok('legacy form + nothing identifying the app ⇒ direct (a form request, exactly as today)');

assert.deepStrictEqual(R(WITH_FORM, { entry_mode: 'app' }, NONE), { mode: 'app' }, 'the marker alone');
assert.deepStrictEqual(R(WITH_FORM, {}, WEB), { mode: 'app' }, 'the web app deployment alone');
assert.deepStrictEqual(R(WITH_FORM, {}, NATIVE), { mode: 'app' }, 'the native app deployment alone');
assert.deepStrictEqual(R(WITH_FORM, { checkout_ticket: 'abc' }, NONE), { mode: 'app' }, 'a guest checkout ticket alone');
assert.deepStrictEqual(R(WITH_FORM, { entry_mode: 'app' }, FORM_HDR), { mode: 'app' }, 'the marker beats a form header');
assert.deepStrictEqual(R(WITH_FORM, { entry_mode: 'app' }, WEB), { mode: 'app' });
ok('legacy form + ANY app signal (marker, web or native deployment, guest ticket) ⇒ app');

for (const v of ['', null, undefined]) assert.deepStrictEqual(R(WITH_FORM, { checkout_ticket: v }, NONE), { mode: 'direct' }, `an empty ticket (${JSON.stringify(v)}) is not a signal`);
ok('an absent / empty checkout_ticket is not an app signal');

// ── 3. the mismatch: claims an app deployment AND sends a non-app marker ⇒ refused (web and native; either kind of restaurant) ──
for (const hdr of [WEB, NATIVE]) {
  for (const rid of [WITH_FORM, NO_FORM]) {
    assert.deepStrictEqual(R(rid, { entry_mode: 'direct' }, hdr), { refuse: 'entry_mode' }, "an app header with the marker 'direct' is refused");
    assert.deepStrictEqual(R(rid, { entry_mode: 'kiosk' }, hdr), { refuse: 'entry_mode' }, 'an app header with a junk marker is refused');
    assert.deepStrictEqual(R(rid, { entry_mode: 'app' }, hdr), { mode: 'app' });
    assert.deepStrictEqual(R(rid, {}, hdr), { mode: 'app' }, 'marker omitted under an app header is not a mismatch');
  }
}
ok('an app deployment header with a non-app marker ⇒ refuse entry_mode (web + native); omitted or app marker ⇒ app');

// ── 4. malformed inputs never throw and never become direct for a form-less restaurant ──
for (const body of [null, undefined, 'x', 7, []]) {
  assert.deepStrictEqual(R(NO_FORM, body, NONE), { mode: 'app' });
  assert.deepStrictEqual(R(WITH_FORM, body, NONE), { mode: 'direct' });
}
assert.deepStrictEqual(R(WITH_FORM, {}, { deployment: 'not-a-deployment' }), { mode: 'direct' }, 'an unknown deployment id is not the app');
ok('malformed bodies / unknown deployment ids: no throw; form-less ⇒ app, with-form ⇒ direct');

// ── 5. the manifest is the authority: the same restaurant flips when the manifest it is judged by changes ──
const sitesNoForms = { ...PLATFORM.sites, deployments: PLATFORM.sites.deployments.filter((d) => !(d.app === 'orders' && d.context !== PLATFORM_CONTEXT)) };
assert.deepStrictEqual(resolveEntryMode({ rid: WITH_FORM, body: {}, clientHdr: NONE, sites: sitesNoForms }), { mode: 'app' }, 'the day its form is retired from the manifest, the same request is an app order');
ok('retiring a form from the manifest turns that restaurant app-only (data, no code change)');

// ── 6. applyEntryMode: writes the RESOLVED mode onto the handler's own body; a direct body is left byte-identical ──
{
  const b = { a: 1 }; const snap = JSON.stringify(b);
  assert.deepStrictEqual(applyEntryMode(b, { rid: WITH_FORM, clientHdr: NONE }), { mode: 'direct' });
  assert.strictEqual(JSON.stringify(b), snap, 'a form body is not touched');
  const d = { entry_mode: 'direct', a: 1 }; const dsnap = JSON.stringify(d);
  assert.deepStrictEqual(applyEntryMode(d, { rid: WITH_FORM, clientHdr: FORM_HDR }), { mode: 'direct' });
  assert.strictEqual(JSON.stringify(d), dsnap, "a form body that says 'direct' is not touched");
  const c = { a: 1 };
  assert.deepStrictEqual(applyEntryMode(c, { rid: NO_FORM, clientHdr: NONE }), { mode: 'app' });
  assert.strictEqual(c.entry_mode, 'app', 'the marker is forced for a form-less restaurant');
  const e = { entry_mode: 'direct' };
  assert.deepStrictEqual(applyEntryMode(e, { rid: NO_FORM, clientHdr: NONE }), { mode: 'app' });
  assert.strictEqual(e.entry_mode, 'app', "a body claiming 'direct' is overwritten");
  const f = { entry_mode: 'direct' };
  assert.deepStrictEqual(applyEntryMode(f, { rid: WITH_FORM, clientHdr: WEB }), { refuse: 'entry_mode' });
  assert.strictEqual(f.entry_mode, 'direct', 'a refused body is not rewritten');
}
ok('applyEntryMode: app ⇒ body.entry_mode forced to app; direct ⇒ body byte-identical; refuse ⇒ untouched');

// ── 7. isAppGuest: the RESOLVED mode + the verified uid, never a header ──
assert.strictEqual(isAppGuest('app', null), true);
assert.strictEqual(isAppGuest('app', 'u1'), false, 'a verified member is not a guest');
assert.strictEqual(isAppGuest('direct', null), false, 'a form request is never an app guest');
assert.strictEqual(isAppGuest('app', undefined), false, 'strict null: an unresolved identity is passed as null by the handlers');
assert.strictEqual(isAppGuest({ deployment: appDep.id }, null), false, 'a header object is not a mode (the old argument shape must not pass)');
ok('isAppGuest(mode, uid) = mode is app AND uid is strictly null');

console.log(`entry-mode: OK (${n})`);
