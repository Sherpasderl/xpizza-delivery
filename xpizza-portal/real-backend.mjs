// The REAL catalog backend for the portal's cells (moved verbatim from structure-s3.test.mjs; used by it and by structure-s4-ui):
// 5f's chain over one store — the seed stored → the real publishVersion → the real identity bootstrap → getEditableCatalogCore /
// editCatalogCore, the caller through the real authorizeCatalogEdit; the portal's api.js request bodies travel verbatim. `freq` is the
// functions tree it runs: this repo's, or a snapshot of a peer's pinned commit (s4Snapshot — approach (A), advisor 11-13).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const clone = (v) => JSON.parse(JSON.stringify(v));
// the ONE stub every cell shares: the platform-structure switches, as 5f's own cells inject them (choice-compare.test.js:11)
export function installSwitches(freq, get) {
  const p = freq.resolve('./catalog/platform-structure');
  const real = freq('./catalog/platform-structure');
  freq.cache[p] = { id: p, filename: p, loaded: true, exports: { ...real, structureCapabilities: () => ({ ...real.structureCapabilities(), ...get() }) } };
}
// approach (A): the peer's functions tree at a PINNED commit, as `git archive` writes it — in a temp dir (node_modules linked to this
// repo's), removed when the process ends; nothing is written in any worktree
export function s4Snapshot(ref, extra = []) {   // extra: more repo-root paths the pinned tree loads (U3: the driver's completion builder)
  // Codex #747 P3: a ref or path is never read as a git option, and an extra is repository-relative (no leading «-», no absolute path, no «..»)
  if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error('s4Snapshot: a ref, never an option');
  for (const p of extra) if (typeof p !== 'string' || !p || p.startsWith('-') || isAbsolute(p) || p.split(/[\\/]/).includes('..')) throw new Error(`s4Snapshot: «${p}» is not repository-relative`);
  const dir = mkdtempSync(join(tmpdir(), 'portal-s4ref-'));
  // the functions tree and the two order forms its seed reads (catalog/form-menu-source.js:31-32), paths from the repo root
  const tar = execFileSync('git', ['archive', '--format=tar', ref, '--', 'xpizza-functions', 'xpizza-orders/index.html', 'la-musa-orders/index.html', ...extra], { cwd: join(DIR, '..'), maxBuffer: 1 << 28 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  symlinkSync(join(DIR, '..', 'xpizza-functions', 'node_modules'), join(dir, 'xpizza-functions', 'node_modules'));
  process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
  return createRequire(join(dir, 'xpizza-functions', 'package.json'));
}

// opts.manager (G7a, Codex #850-2): the caller is a MANAGER holding the per-manager «Puede editar el menú y los precios» permission
// (5f's own seed shape, test/publish-request.emulator.test.js:68) — the editable read, the save AND «Enviar al dueño» then run
// through 5f's real cores: getEditableCatalogCore (publish_via_request / publish_request_sent), editCatalogCore, and the real
// catalogRequestPublish route (access/team-http-core handle → requestPublishCore). failNextRequest() makes the next request's
// draft read throw once, so the REAL core answers its own 503 (nothing is recorded).
export async function makeBackend(freq, rid, { manager = false } = {}) {
  const { buildSourceFromCode } = freq('./tools/seed-source-store');
  const { makeDb } = freq('./catalog/firestore-fake');
  const { createFakeDb } = freq('./merchant/_fake-db');
  const { Timestamp } = freq('firebase-admin/firestore');
  const { sourceRefOf } = freq('./catalog/source-store');
  const { publishVersion } = freq('./catalog/catalog-publish');
  const { readPublishBaseline, buildPublishCandidate } = freq('./tools/publish-version');
  const { bootstrapIdentityStamps } = freq('./catalog/identity-bootstrap');
  const { getActiveVersionId } = freq('./catalog/catalog-firestore');
  const { authorizeCatalogEdit } = freq('./catalog/catalog-edit-auth');
  const { editCatalogCore } = freq('./catalog/edit-catalog-handler');
  const { getEditableCatalogCore } = freq('./catalog/portal-reads');
  const PR = freq('./catalog/publish-request');
  const U = 'uOwnerS3';
  const MGR = 'uMgrS3';
  let caller = manager ? MGR : U;
  const fsdb = makeDb();
  const rtdb = createFakeDb({ brands: { [rid]: { name: rid, active: true, locations: { [rid]: 'member' }, activation: { state: 'legacy', since: 1 } } },
    restaurants: { [rid]: { identity: { name: rid } } }, ...(manager ? { platform_config: { membership_writes_enabled: true } } : {}), brand_members: { [rid]: { owners: { [U]: { granted_at: 1 } },
      ...(manager ? { managers: { [rid]: { [MGR]: { granted_at: 1 } } }, manager_perms: { [MGR]: { can_edit_menu: true } }, profiles: { [MGR]: { name: 'Dania Reyes', email: 'm@x.hn' } } } : {}) } } });
  const seed = clone(buildSourceFromCode(rid));
  await fsdb.collection('restaurants').doc(rid).set({ pricing_key_mode: seed.key_mode });
  await sourceRefOf(fsdb, rid).set(seed);
  { const b = await readPublishBaseline(fsdb, rid, { fromStore: true }); const { input, expected } = buildPublishCandidate(rid, b, { source_sha: 's3ui' }); await publishVersion(fsdb, rid, input, { expected }); }
  assert.equal((await bootstrapIdentityStamps(fsdb, rid)).stamped, true, `premise: the real bootstrap stamped ${rid}`);
  const readActiveBuilt = async () => PR.readActiveBuiltFrom(fsdb, rid);
  const authorize = (r, q) => authorizeCatalogEdit({ db: rtdb, verifyIdToken: async () => ({ uid: caller }) }, q, r);
  const rq = (m, auth) => ({ method: m, query: { restaurantId: rid }, get: (h) => (String(h).toLowerCase() === 'authorization' ? auth : undefined) });
  const toPrecondition = (v) => { if (typeof v !== 'string') return v; const [a, b] = v.split('.'); return /^\d+$/.test(a || '') && /^\d+$/.test(b || '') ? new Timestamp(Number(a), Number(b)) : v; };
  const addProductIo = freq('./catalog/add-product-io').addProductIo({ fs: fsdb, rtdb });
  const read = await getEditableCatalogCore({ db: rtdb, fsdb, readActiveVersionId: getActiveVersionId, readActiveBuilt, authorize, now: () => 6000 }, rq('GET', 'Bearer t'));
  assert.equal(read.status, 200, `premise: the editable read (${JSON.stringify(read.body).slice(0, 200)})`);
  const calls = [];
  // the portal's fetch → the real save core (the URL, method, headers and JSON body as api.js sent them)
  let failRequest = false; let failSent = false;
  const failNextSentRead = () => { failSent = true; };
  const as = (who) => { caller = who === 'owner' ? U : MGR; };
  const failNextRequest = () => { failRequest = true; };
  const reqDeps = { db: rtdb, get fs() { return fsdb; }, readActiveBuilt,
    readDraft: async (r) => { if (failRequest) { failRequest = false; throw new Error('draft read unavailable (planted once)'); } return PR.readDraftFrom(fsdb, r); },
    get addProduct() { return addProductIo; }, verifyIdToken: async () => ({ uid: caller }), now: () => 8000, randomToken: () => 'tok' };
  const { handle } = freq('./access/team-http-core');
  const fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const out = (r) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => clone(r.body) });
    const auth = opts.headers && (opts.headers.Authorization || opts.headers.authorization);
    if (u.pathname === '/getEditableCatalog') {
      calls.push({ fn: 'getEditableCatalog' });
      return out(await getEditableCatalogCore({ db: rtdb, fsdb, readActiveVersionId: getActiveVersionId, readActiveBuilt, authorize, now: () => 6000,
        _readRequestSent: async (...a) => { if (failSent) { failSent = false; throw new Error('request read unavailable (planted once)'); } return PR.isRequestSent(...a); } },
        { method: 'GET', query: Object.fromEntries(u.searchParams), get: (h) => (String(h).toLowerCase() === 'authorization' ? auth : undefined) }));
    }
    if (u.pathname === '/catalogRequestPublish') {
      const body = JSON.parse(opts.body);
      calls.push({ fn: 'catalogRequestPublish', body });
      return out(await handle('catalogRequestPublish', reqDeps, { method: 'POST', body, query: Object.fromEntries(u.searchParams), get: (h) => (String(h).toLowerCase() === 'authorization' ? auth : undefined) }));
    }
    assert.equal(u.pathname, '/editCatalog', `only the save is expected here, got ${u.pathname}`);
    const body = JSON.parse(opts.body);
    calls.push(body);
    const r = await editCatalogCore({ db: fsdb, authorize, readActiveBuilt, toPrecondition, addProduct: addProductIo }, body, rq('POST', opts.headers && opts.headers.Authorization));
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => clone(r.body) };
  };
  // the STORED draft published as the new live version, and a fresh editable read after it — for a cell whose
  // diff needs a published staged entry (S4-E: staged drop / rename / promote)
  // the merchant's REAL publish (publishEditedCore, as portal/functions.js wires it), bound to the save's edit token
  const { publishEditedCore } = freq('./catalog/publish-edited-handler');
  const publish = async (editToken, acknowledgedChanges = [], fiscalAck = false) => publishEditedCore({ db: fsdb, authorize, readActiveBuilt,
    readDraft: () => PR.readDraftFrom(fsdb, rid), publishVersion, addProduct: addProductIo }, { restaurantId: rid, token: editToken, acknowledgedChanges, fiscalAck }, rq('POST', 'Bearer t'));
  const reread = async () => (await getEditableCatalogCore({ db: rtdb, fsdb, readActiveVersionId: getActiveVersionId, readActiveBuilt, authorize, now: () => 7000 }, rq('GET', 'Bearer t'))).body;
  return { read: read.body, fetch, calls, publish, reread, failNextRequest, failNextSentRead, as, rtdb, uidOf: (who) => (who === 'owner' ? U : MGR) };
}
