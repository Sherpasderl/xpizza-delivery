'use strict';
// B7 r1 §6 — the release preflight core. The identities are produced by the REAL writers (materialize over a real draft; the
// profile writer); the dispatch literals are read from the REAL dispatch client sources of this tree.
// Run: node tools/identity-preflight.test.js
const { draftTokenOf } = require('../test/_draft-token');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { preflight, hubLiteralsOf, linesOf, REQUIRED } = require('./identity-preflight-core');
const S = require('../branches/branch-store');
const { OWNERSHIP } = require('../branches/identity-ownership');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');
const { seeded: seeded_base } = require('../test/_seed-id-claims');   // G7a A0: a world runs the owner's REAL id-claim seed before its first create

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
let FINISHED = false;
process.on('exit', (c) => { if (c === 0 && !FINISHED) { console.error('identity-preflight: FAILED — exited without completing'); process.exitCode = 1; } });

const NOW = 1_800_000_000_000;
const DAY = { open: true, start: '11:00', end: '22:00' };
const H7 = { sun: DAY, mon: { open: false }, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY };
const REPO = path.join(__dirname, '..', '..');
const SRC = { dispatch: fs.readFileSync(path.join(REPO, 'xpizza-dispatch', 'xpizza-delivery.js'), 'utf8'), mobile: fs.readFileSync(path.join(REPO, 'xpizza-dispatch-mobile', 'xpizza-delivery.js'), 'utf8') };
const codes = (r) => r.findings.map((f) => `${f.code}${f.rid ? `:${f.rid}` : ''}${f.fields ? `:${f.fields.join('+')}` : ''}`).sort();

(async () => {
  // ── the rules' own required list, and the real sources ──
  {
    const rules = JSON.parse(fs.readFileSync(path.join(REPO, 'xpizza-reference', 'database.rules.json'), 'utf8')).rules.restaurants.$restaurant_id.identity['.validate'];
    const listed = /hasChildren\(\[([^\]]+)\]\)/.exec(rules)[1].split(',').map((s) => s.replace(/'/g, '').trim());
    assert.deepStrictEqual([...REQUIRED].sort(), listed.sort(), 'IP-REQUIRED the required children are the rules\' own hasChildren list');
    for (const k of REQUIRED) assert.ok(OWNERSHIP[k], `every required child is in the ownership table: ${k}`);
    for (const [name, text] of Object.entries(SRC)) {
      const h = hubLiteralsOf(text);
      assert.ok(h.blocks >= 1 && h.hubs.length >= 2 && h.unread.length === 0, `IP-LITERALS ${name}: the real source's hub literals are all read (${h.blocks} blocks, ${h.hubs.length} hubs)`);
      assert.ok(h.hubs.every((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng) && Math.abs(x.lat) <= 90));
    }
    const pairs = (t) => [...new Set(hubLiteralsOf(t).hubs.map((h) => JSON.stringify([h.rid, h.lat, h.lng])))].sort();
    assert.deepStrictEqual(pairs(SRC.mobile), pairs(SRC.dispatch), 'IP-LITERALS the two clients carry the same hubs (a RESTAURANT.lat member resolves to its literal)');
    ok('IP-REQUIRED / IP-LITERALS: the required list is the rules\' own; every hub literal of the real dispatch and dispatch-mobile sources is read, incl. a member that points at RESTAURANT');
  }

  // ── a world built by the real writers: a founder-shaped identity per dispatch literal + a materialized branch + a draft ──
  const hubs = hubLiteralsOf(SRC.dispatch).hubs;
  const build = async () => {
    const seed = { platform_config: { membership_writes_enabled: true, service_bounds: { min_lat: 13, max_lat: 17, min_lng: -90, max_lng: -83 } },
      brands: { tb_brand: { name: 'Third', active: true, locations: { tb_sur: 'member' }, activation: { state: 'on', since: 1 }, projection_gen: 1 } },
      restaurants: { tb_sur: { identity: { name: 'Third', brand_id: 'tb_brand', location_name: 'Sur', phone: '+50431234567', hours: H7, prep_default_min: 20, hub_lat: 15.6, hub_lng: -88, address_line: 'Calle 1',
        zone: { type: 'circle', radius_km: 5 }, delivery_radius_km: 5, whatsapp_instance: '', whatsapp_enabled: false, active: true, active_changed_at: 1, version: 3, display_mark: 'T' } } } };
    for (const h of hubs) seed.restaurants[h.rid] = { identity: { name: 'F', hub_lat: h.lat, hub_lng: h.lng, phone: '+50499990000', whatsapp_instance: 'i', whatsapp_enabled: true, delivery_radius_km: 7, hours: H7, active: true, version: 1, display_mark: 'F' } };
    const db = (await seeded_base(fakeRtdb(seed)));
    for (const [name, op] of [['Centro', 'op1'], ['Plaza', 'op2']]) {
      const c = await S.createDraft(db, { input: { brand_id: 'tb_brand', location_name: name, phone: '+50471234567', hours: H7, prep_default_min: 25 }, opId: op, callerUid: 'own1', now: NOW, clock: () => NOW });
      assert.strictEqual(c.ok, true, JSON.stringify(c));
    }
    const m = await S.materializeBranch(db, { rid: 'tb_brand_centro', token: await draftTokenOf(db, 'tb_brand_centro'), location: { hub: { lat: 15.51, lng: -88.03 }, address_line: 'Blvd 1' }, now: NOW, clock: () => NOW });
    assert.strictEqual(m.ok, true, JSON.stringify(m));
    assert.strictEqual((await S.updateBranchProfile(db, { rid: 'tb_sur', patch: { prep_default_min: 30 }, expected: 3, now: NOW })).ok, true);
    db.root.restaurants.tb_brand_centro.identity.display_mark = 'T';   // the display-name tool's field (owner-run, see the runbook)
    return db;
  };
  const run = (db, over = {}) => preflight({ restaurants: db.get('restaurants'), writesEnabled: db.get('platform_config/membership_writes_enabled'), dispatchSources: SRC, ...over });

  {
    const db = await build();
    const r = run(db);
    assert.deepStrictEqual(r.findings, [], 'IP-PASS');
    assert.deepStrictEqual([r.ok, r.counts.identities, r.counts.drafts, r.counts.hub_literals], [true, 2 + new Set(hubs.map((h) => h.rid)).size, 1, hubLiteralsOf(SRC.dispatch).hubs.length + hubLiteralsOf(SRC.mobile).hubs.length]);
    assert.strictEqual(linesOf(r).slice(-1)[0].startsWith('PASS'), true);
    ok('IP-PASS: identities written by the real writers (materialize, the profile writer), a real draft, hubs equal to the dispatch literals, the switch on → PASS with counts');
  }

  // ── each finding, one at a time ──
  {
    const first = hubs[0].rid;
    const literalsOfFirst = [...hubLiteralsOf(SRC.dispatch).hubs, ...hubLiteralsOf(SRC.mobile).hubs].filter((h) => h.rid === first).length;   // one finding per literal
    const cases = [
      ['required_missing:tb_sur:whatsapp_instance+hours', (db) => { delete db.root.restaurants.tb_sur.identity.hours; delete db.root.restaurants.tb_sur.identity.whatsapp_instance; }],
      ['unknown_key:tb_sur:anything+zzz', (db) => { db.root.restaurants.tb_sur.identity.zzz = 1; db.root.restaurants.tb_sur.identity.anything = 'x'; }],
      ['display_mark_unset:tb_sur', (db) => { delete db.root.restaurants.tb_sur.identity.display_mark; }],
      ['display_mark_unset:tb_sur', (db) => { db.root.restaurants.tb_sur.identity.display_mark = 'ABC'; }],
      ['identity_phone_not_mobile:tb_sur', (db) => { db.root.restaurants.tb_sur.identity.phone = '+50422223333'; }],
      ['draft_phone_not_mobile:tb_brand_plaza', (db) => { db.root.restaurants.tb_brand_plaza.draft.phone = '+15551234567'; }],
      ['identity_malformed:tb_sur', (db) => { db.root.restaurants.tb_sur.identity = 'x'; }],
      [`hub_differs:${first}:hub_lat+hub_lng`, (db) => { db.root.restaurants[first].identity.hub_lat += 0.0000001; }, literalsOfFirst],
      [`hub_identity_missing:${first}`, (db) => { delete db.root.restaurants[first]; }, literalsOfFirst],
    ];
    for (const [code, breakIt, times = 1] of cases) {
      const db = await build(); breakIt(db);
      const r = run(db);
      assert.deepStrictEqual(codes(r), Array(times).fill(code), `IP-FINDING ${code}`);
      assert.strictEqual(r.ok, false);
      assert.ok(linesOf(r).slice(-1)[0].startsWith('HALT'));
    }
    const db = await build();
    for (const [v, word] of [[false, 'off'], [null, 'off'], [undefined, 'off'], ['true', 'off'], [1, 'off'], [true, 'on']]) {
      const r = run(db, { writesEnabled: v });
      assert.deepStrictEqual([r.ok, codes(r)], [true, []], `IP-INFO the write switch ${String(v)} is never a finding`);
      assert.ok(linesOf(r).includes(`  INFO membership writes switch: ${word} (not required for this release)`), `IP-INFO the switch line reads ${word} for ${String(v)}`);
      assert.ok(linesOf(r).slice(-1)[0].startsWith('PASS'), 'IP-INFO the release may proceed');
    }
    assert.deepStrictEqual(codes(run(db, { dispatchSources: {} })), ['dispatch_source_missing']);
    assert.deepStrictEqual(codes(run(db, { dispatchSources: { a: 'const x = 1;' } })), ['dispatch_literals_not_found']);
    assert.deepStrictEqual(codes(run(db, { dispatchSources: { a: 'const ALLOWED_HUBS = { tb_sur: { lat: someVar, lng: -88 } };' } })), ['dispatch_literal_unreadable:tb_sur']);
    ok('IP-FINDING: a missing required child, a key outside the ownership table, an unset / overlong mark, a non-mobile identity or draft phone, a malformed identity, a hub that differs from (or is missing for) a dispatch literal; the write switch is one informational on/off line, never a finding, and unreadable dispatch sources each HALT with exactly their code');
  }

  // ── the output carries names and counts only ──
  {
    const db = await build();
    db.root.restaurants.tb_sur.identity.phone = '+50422223333'; db.root.restaurants.tb_sur.identity.secret_key = 'S3CRET-VALUE'; db.root.restaurants[hubs[0].rid].identity.hub_lat = 14.123456;
    const text = linesOf(run(db)).join('\n');
    for (const leak of ['+504', '22223333', 'S3CRET', '14.123456', String(hubs[0].lat)]) assert.ok(!text.includes(leak), `IP-NO-VALUES the output never carries a stored value (${leak})`);
    for (const l of text.split('\n').filter((x) => x.startsWith('  FAIL'))) assert.match(l, /^  FAIL [a-z_]+( rid=[A-Za-z0-9_-]+)?( source=[^\s=]+)?( fields=[a-z_,]+)?$/, 'IP-NO-VALUES a finding line is a code, a rid, a source name and field names — nothing else');
    assert.ok(text.includes('secret_key') && text.includes('tb_sur'), 'field names and rids are shown');
    ok('IP-NO-VALUES: the printed lines carry rids, field names, codes and counts — no phone, coordinate or stored value');
  }

  FINISHED = true;
  console.log(`\nidentity-preflight: OK (${n})`);
})().catch((e) => {   // the failing cell's id first (the planted-bug runner reads it)
  const m = /^((?:B7|IP)-[A-Z0-9-]+)/.exec(String((e && e.message) || ''));
  if (m) console.error(`✗ ${m[1]}`);
  console.error(e); process.exit(1);
});
