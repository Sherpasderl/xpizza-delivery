'use strict';
// PLATFORM F1 — the owner brands CLI's logic over an injected RTDB handle (tools/brands-admin.js adds only the project guard,
// the Admin app and argv). DRY RUN unless `apply`: a mutation command writes ONE path, and only with apply. Exit codes:
// 0 ok / dry run / no-op, 1 refusal or membership findings, 2 usage.
const { validateBrand, checkMembership, checkResolution } = require('./brand-model');
const S = require('./brand-store');

// Never fail open: absent (null) is an empty /brands; any other non-plain-object root (a scalar, or an array — RTDB returns a
// 0..n-keyed map as one) is itself a finding. ONE reader for status and resolution.
async function readBrandsRoot(rtdb) {
  const root = await S.readNode(rtdb, 'brands');
  const rootOk = root === null || (typeof root === 'object' && !Array.isArray(root));
  return { brands: rootOk && root !== null ? root : {}, findings: rootOk ? [] : [{ code: 'brands_root_invalid', type: Array.isArray(root) ? 'array' : typeof root }] };
}

// ── G6 S3: the one-time NAME seed (`seed-names`) ────────────────────────────────────────────────────────────────────────────
// ONE complete namespace (Codex #702): since S3 every creation and every rename reserves the name it uses —
//   brand_names/{nameKey(brand name)}                      = a creation's { brand_id, op_id, inc } | a rename's { kind, brand_id, op_id, tok }
//   brand_branch_names/{brand}/{nameKey(location_name)}    = the allocator's { op_id, inc } | a rename's / an enrichment's { kind, rid, op_id, tok }
// and trusts a free key. Brands and branches that predate it (legacy founders included) hold none: this gives EACH existing brand
// and EACH existing branch identity with a name its reservation ({ …, op_id: 'seed' }), then writes the marker
// brand_names_meta/seeded. Until the marker is there every creation and every rename answers names_not_seeded.
// RUNBOOK: inside the A0 window — branch writes OFF → id seed → THIS seed (dry run, then --apply) → enable.
// DRY RUN unless --apply. Prints ids and counts only. It runs only with the write switch OFF
// (platform_config/membership_writes_enabled) and while NO brand lock is held (every creation and rename runs under one; an
// unreadable lock counts as held). NOTHING is written — no reservation, no marker — when a root is malformed, a brand is invalid,
// two brands share a name, two branches of one brand share a name, or a name is already held for another owner (`conflicts`: the
// owner renames / removes one first). After writing, everything is read AGAIN: any change meanwhile ⇒ no marker (run it again).
// `stray` (a brand-name reservation whose brand is gone or carries another name) is reported, never removed here.
const { nameKey } = require('../branches/rid-alloc');
const SEED_OP = 'seed';
const NAMES_SEEDED = 'brand_names_meta/seeded';
const WRITES_SWITCH = 'platform_config/membership_writes_enabled';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (map, k) => (isObj(map) && Object.prototype.hasOwnProperty.call(map, k) ? map[k] : undefined);   // never an inherited member («constructor» is a valid name)
const sorted = (m) => [...m.keys()].sort().map((k) => [k, m.get(k)]);
function planNameSeed({ brands, names, identities, branchNames, opMaps }) {
  const B = isObj(brands) ? brands : {};
  const invalid = []; const byKey = new Map();
  for (const id of Object.keys(B).sort()) {
    if (!validateBrand(id, B[id]).ok) { invalid.push(id); continue; }
    const k = nameKey(B[id].name); byKey.set(k, (byKey.get(k) || []).concat(id));
  }
  const write = []; const kept = []; const conflicts = [];
  for (const [key, ids] of sorted(byKey)) {
    const cur = own(names, key);
    if (ids.length > 1) { conflicts.push({ code: 'same_name', brands: ids }); continue; }
    if (cur == null) write.push({ key, brand_id: ids[0] });
    else if (isObj(cur) && cur.brand_id === ids[0]) kept.push(key);
    else conflicts.push({ code: 'held_for_another', brands: [ids[0], isObj(cur) && typeof cur.brand_id === 'string' ? cur.brand_id : '?'] });
  }
  const stray = Object.keys(isObj(names) ? names : {}).filter((key) => { const v = own(names, key); return !(isObj(v) && (byKey.get(key) || []).includes(v.brand_id)); }).length;
  // every branch identity that carries a name, per brand (a listed rid with no identity is a draft: its creation reserved its name)
  const branchWrite = []; let branchKept = 0; const branchSig = [];
  for (const id of Object.keys(B).sort()) {
    if (invalid.includes(id)) continue;
    const per = new Map();
    for (const rid of Object.keys(B[id].locations).sort()) {
      const idn = own(identities, rid);
      if (!(isObj(idn) && typeof idn.location_name === 'string' && idn.location_name)) continue;
      const k = nameKey(idn.location_name); per.set(k, (per.get(k) || []).concat(rid));
    }
    for (const [key, rids] of sorted(per)) {
      branchSig.push([id, key, rids]);
      if (rids.length > 1) { conflicts.push({ code: 'same_branch_name', brand: id, rids }); continue; }
      const cur = own(own(branchNames, id), key); const map = isObj(cur) ? own(own(opMaps, id), cur.op_id) : undefined;
      if (cur == null) branchWrite.push({ brand_id: id, key, rid: rids[0] });
      else if (isObj(cur) && (cur.rid === rids[0] || (isObj(map) && map.rid === rids[0]))) branchKept += 1;
      else conflicts.push({ code: 'branch_name_held_for_another', brand: id, rid: rids[0] });
    }
  }
  return { write, kept, conflicts, invalid, stray, branchWrite, branchKept, sig: JSON.stringify([sorted(byKey), branchSig]) };
}
async function activeLocks(rtdb, nowMs) {
  const ops = await S.readNode(rtdb, 'brand_ops');
  return Object.values(isObj(ops) ? ops : {}).filter((o) => !(isObj(o) && isObj(o.lease) && Number.isFinite(o.lease.until) && o.lease.until <= nowMs)).length;
}
// every root the plan reads: absent is empty; any other non-object (a scalar, an array) is a FINDING — never read as «nothing there»
async function readNameSeedInputs(rtdb) {
  const { brands, findings } = await readBrandsRoot(rtdb);
  const out = { brands }; const all = [...findings];
  for (const [k, path] of [['names', 'brand_names'], ['branchNames', 'brand_branch_names'], ['opMaps', 'branch_op_ids'], ['restaurants', 'restaurants']]) {
    const v = await S.readNode(rtdb, path);
    if (!(v === null || isObj(v))) all.push({ code: 'root_invalid', root: path, type: Array.isArray(v) ? 'array' : typeof v });
    out[k] = isObj(v) ? v : {};
  }
  out.identities = Object.fromEntries(Object.keys(out.restaurants).filter((rid) => isObj(out.restaurants[rid]) && isObj(out.restaurants[rid].identity)).map((rid) => [rid, out.restaurants[rid].identity]));
  return { inputs: out, findings: all };
}
async function runNameSeed({ rtdb, apply, nowMs, log }) {
  const out = (o, code) => { log(JSON.stringify(o, null, 2)); return code; };
  const switchOn = async () => (await S.readNode(rtdb, WRITES_SWITCH)) === true;
  if (await switchOn()) return out({ refused: 'writes_enabled' }, 1);
  const held = await activeLocks(rtdb, nowMs);
  if (held) return out({ refused: 'writer_active', locks: held }, 1);
  const first = await readNameSeedInputs(rtdb);
  if (first.findings.length) return out({ refused: 'root_invalid', findings: first.findings }, 1);   // nothing is planned over a malformed root
  const plan = planNameSeed(first.inputs);
  const seeded = isObj(await S.readNode(rtdb, NAMES_SEEDED));
  const counts = { to_write: plan.write.length, kept: plan.kept.length, branch_to_write: plan.branchWrite.length, branch_kept: plan.branchKept, conflicts: plan.conflicts, invalid: plan.invalid, stray: plan.stray, seeded };
  if (plan.conflicts.length || plan.invalid.length) return out({ ...counts, refused: 'not_clean' }, 1);
  if (!apply) return out({ ...counts, dry_run: true }, 0);
  for (const w of plan.write) {
    const r = await rtdb.ref(`brand_names/${w.key}`).transaction((cur) => (cur === null ? { brand_id: w.brand_id, op_id: SEED_OP } : undefined));
    const v = r.snapshot.val();
    if (!(isObj(v) && v.brand_id === w.brand_id)) return out({ ...counts, refused: 'changed_during_seed' }, 1);
  }
  for (const w of plan.branchWrite) {
    const r = await rtdb.ref(`brand_branch_names/${w.brand_id}/${w.key}`).transaction((cur) => (cur === null ? { rid: w.rid, op_id: SEED_OP } : undefined));
    const v = r.snapshot.val();
    if (!(isObj(v) && v.rid === w.rid && v.op_id === SEED_OP)) return out({ ...counts, refused: 'changed_during_seed' }, 1);
  }
  const again = await readNameSeedInputs(rtdb);
  const after = again.findings.length ? null : planNameSeed(again.inputs);
  if (!after || after.sig !== plan.sig || after.write.length || after.branchWrite.length || after.conflicts.length || after.invalid.length || (await switchOn()) || (await activeLocks(rtdb, nowMs))) return out({ ...counts, refused: 'changed_during_seed' }, 1);
  await rtdb.ref(NAMES_SEEDED).transaction((cur) => (cur === null ? { at: nowMs, count: plan.write.length + plan.kept.length, branches: plan.branchWrite.length + plan.branchKept } : undefined));
  return out({ ...counts, written: plan.write.length, branch_written: plan.branchWrite.length, seeded: true }, 0);
}

async function runBrandsAdmin({ rtdb, op, id, apply, nowMs, log }) {
  if (op === 'status') {
    // An invalid brand inside a valid root is checkMembership's brand_invalid finding.
    const { brands, findings } = await readBrandsRoot(rtdb);
    findings.push(...checkMembership(brands, await S.readIdentities(rtdb)));
    const summary = Object.fromEntries(Object.keys(brands).sort().map((b) => {
      const st = brands[b] && brands[b].activation && brands[b].activation.state;
      return [b, { state: st === undefined ? null : st, valid: validateBrand(b, brands[b]).ok }];
    }));
    // G6 S2 (advisor 2026-12-04) — a COUNT only, never a finding: brands that are OFF and carry no founding_rid (brand-model.js).
    // A brand created since S2 always has one until its first activation; a count above 0 means brands created BEFORE S2 that
    // are off — either never activated (their «primera sucursal» is unmarked) or activated once and turned off (nothing to mark;
    // the record cannot tell the two apart, so it is the owner who decides, never a guess).
    const foundingUnmarked = Object.keys(brands).filter((b) => validateBrand(b, brands[b]).ok && brands[b].activation.state === 'off' && brands[b].founding_rid === undefined).length;
    log(JSON.stringify({ brands: summary, founding_unmarked: foundingUnmarked, findings }, null, 2));
    return findings.length ? 1 : 0;
  }
  if (op === 'seed-names') return runNameSeed({ rtdb, apply, nowMs, log });
  if (op === 'resolution') {
    // ML r4 §1 E2 rollout gate (read-only; run before any multi-location slice deploys and again before A1): every restaurant
    // resolves to a brand, each legacy founder to itself. Prints rids / brand ids only — no identity values.
    const { brands, findings } = await readBrandsRoot(rtdb);
    const { resolution, findings: unresolved } = checkResolution(brands, await S.readIdentities(rtdb));
    findings.push(...unresolved);
    // legacy_self = resolves to ITSELF and that brand record is LEGACY (Codex #383 P2: a non-legacy brand named after its rid also
    // resolves to itself through an explicit brand_id, and it is not a founder)
    const isLegacy = (r) => { const b = brands[r]; return !!(b && b.activation && b.activation.state === 'legacy'); };
    log(JSON.stringify({ resolution, legacy_self: Object.keys(resolution).filter((r) => resolution[r] === r && isLegacy(r)), findings }, null, 2));
    return findings.length ? 1 : 0;
  }
  if (op === 'seed-legacy' && id) {
    const plan = S.planSeedLegacy({ rid: id, identity: await S.readNode(rtdb, `restaurants/${id}/identity`), existing: await S.readNode(rtdb, S.brandPath(id)), nowMs });
    if (!plan.ok) { log(`brands-admin: REFUSED — ${plan.error}`); return 1; }
    if (plan.noop) { log(`brands-admin: ${S.brandPath(id)} already holds this legacy record — nothing to do`); return 0; }
    log(`brands-admin seed-legacy ${apply ? 'APPLY' : 'DRY RUN'}\n  ${plan.row.path} := ${JSON.stringify(plan.row.to)}`);
    if (!apply) { log('(dry run — nothing written; add --apply)'); return 0; }
    const r = await S.applySeedLegacy(rtdb, plan);
    if (!r.ok) { log(`brands-admin: ${r.error}${r.back !== undefined ? ` — read ${JSON.stringify(r.back)}` : ''}`); return 1; }
    log('brands-admin: created and read back');
    return 0;
  }
  if (op === 'publish' && id) {
    const observedAlert = await S.observeProjectionStale(rtdb, id);   // O1b: read BEFORE the plan — the only alert this publish may clear
    const plan = S.planPublish({ brandId: id, brand: await S.readNode(rtdb, S.brandPath(id)), identities: await S.readIdentities(rtdb), current: await S.readNode(rtdb, S.publicPath(id)) });
    if (!plan.ok) { log(`brands-admin: REFUSED — ${plan.errors.join('; ')}`); return 1; }
    log(`brands-admin publish ${apply ? 'APPLY' : 'DRY RUN'}\n  ${plan.row.path}: ${plan.changed ? 'CHANGES' : 'unchanged'}\n${JSON.stringify(plan.row.to, null, 2)}`);
    if (!apply) { log('(dry run — nothing written; add --apply)'); return 0; }
    if (!plan.changed) { log(`(unchanged — nothing written${(await S.clearProjectionStale(rtdb, id, observedAlert)) ? '; projection_stale alert cleared' : ''})`); return 0; }   // O1b T7: the no-op recovery
    const r = await S.applyPublish(rtdb, plan);
    if (r.error) { log(`brands-admin: REFUSED (fenced) — ${r.error}`); return 1; }
    if (!r.ok) { log(`brands-admin: READ-BACK MISMATCH — read ${JSON.stringify(r.back)}`); return 1; }
    log(`brands-admin: published and read back${(await S.clearProjectionStale(rtdb, id, observedAlert)) ? '; projection_stale alert cleared' : ''}`);
    return 0;
  }
  log('usage: brands-admin.js --project <id> (status | resolution | seed-names | seed-legacy <rid> | publish <brandId>) [--apply]');
  return 2;
}

module.exports = { runBrandsAdmin, planNameSeed, NAMES_SEEDED };
