// ⚠ PROVISIONAL CONTRACT FAKE — NOT a production writer and NEVER the final proof (advisor 12-02, rule 29).
// «Restaurantes» (G6-a) is built dark BEFORE 5f's admin cores exist. This module answers the eight admin callables exactly as
// PLAN-5f-G6-B13-admin-cores r0–r3 + 5f's 12-02 messages specify them, so the portal's logic and DOM can be exercised now. When 5f's
// S1 / S4 / S5 land, every cell that uses this fake is RE-PINNED to the REAL handlers (the PIN re-cut pattern), RED on the
// provisional-only code first; no slot, final 31b proof or Codex happens on this fake.
//
// It is deliberately NOT laxer than the plan: CAS on expected_generation / invite_rev, op_id replay (same payload → same outcome,
// different payload → op_conflict), ever_activated forever, the first branch mandatory in `open`, refusals with no mutation.
//
// The wire it speaks (every shape here is PROVISIONAL until 5f commits it):
//   (5f S1 as built 12-02: EVERY admin endpoint is POST-only with a strict body.)
//   adminListBrands      POST { after? } → { brands: [{ brand_id, name, chip, activation_state, ever_activated, generation, branches: { total, staged, member }, owners, ready_summary? } | { brand_id, invalid: true }], next }
//   adminGetBrand        POST { brand_id } → { brand: { brand_id, name, chip, activation_state, ever_activated, generation }, branches: [{ rid, name, lifecycle, … }],
//                                         owner_invite?: { name, email_masked, status, sent_at, accepted_at, invite_rev } (S4), team: { owners, managers } }
//   adminGetReadiness    POST { brand_id, open, expected_generation } → { generation, branches: [{ rid, items }], closes: [rid] }
//   adminCreateBrand     POST { op_id, name, first_branch, owner } → { outcome, brand_id, rid, draft_token, invite: { invite_id, invite_rev } }
//   adminMarkOwnerInviteSent POST { brand_id, invite_rev, ok } → { outcome }
//   adminResendOwnerInvite   POST { brand_id, invite_rev } → { outcome, invite_id, invite_rev, email }
//   adminActivateBrand / adminDeactivateBrand POST { brand_id, open, expected_generation } → { outcome, generation }
//   adminDeleteDraftBrand POST { brand_id, op_id, expected_generation } → { outcome }
const KEYS = ['catalog', 'catalog_integrity', 'config', 'identity', 'team', 'handheld', 'routing'];
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'marca';
const mask = (e) => { const [u, d] = String(e).split('@'); return `${u.slice(0, 1)}•••@${d}`; };
const ok = (body) => ({ status: 200, body: { outcome: 'committed', ...body } });
const no = (status, error, extra = {}) => ({ status, body: { ok: false, error, ...extra } });

import { createRequire } from 'node:module';
// the server's ONE name comparison (rule 4: imported, never copied) — branch-store.js brandNameTaken / branchNameTaken both use it
const { nameKey } = createRequire(new URL('../xpizza-functions/package.json', import.meta.url))('./branches/rid-alloc');

export function makeContractFake({ admins = ['uAdmin'], now = () => Date.UTC(2026, 11, 1, 22, 5) } = {}) {
  const st = { brands: new Map(), ops: new Map(), names: new Set(), invites: 0, calls: [], uid: 'uAdmin', readiness: new Map(), mailOut: [], publishNow: true };
  const chipOf = (b) => (b.activation === 'on' || b.activation === 'legacy' ? 'active'
    : b.activation === 'off' && b.ever_activated ? 'off'
    : b.activation === 'off' && b.branches.some((x) => x.lifecycle === 'staged') ? 'pending' : 'draft');
  const brandOut = (b) => ({ brand_id: b.id, name: b.name, chip: chipOf(b), activation_state: b.activation, ever_activated: b.ever_activated, generation: b.generation });
  // 5f #610 fold: total = every non-retired branch (drafts included); staged / member = what the brand record lists (the first branch is listed
  // staged while still a draft; later drafts are not in the record); the fake's brands stay under the cap, so total is never null here
  const listed = (b, st) => b.branches.filter((x, i) => (st === 'staged' ? x.lifecycle === 'staged' || (x.lifecycle === 'draft' && i === 0) : x.lifecycle === 'active' || x.lifecycle === 'inactive')).length;
  const row = (b) => ({ ...brandOut(b), branches: { total: b.branches.filter((x) => x.lifecycle !== 'retired').length, staged: listed(b, 'staged'), member: listed(b, 'member') },
    owners: b.owners, ...(b.ready_summary !== undefined ? { ready_summary: b.ready_summary } : {}) });
  const itemsFor = (b, rid) => { const set = st.readiness.get(`${b.id}/${rid}`) || {}; return KEYS.map((key) => (set[key] ? { key, ok: false, fix_hint: set[key] } : { key, ok: true, fix_hint: null })); };
  // PROVISIONAL (5f 12-02, S1 read firm): branches[i].config; drift is the checker's state, seeded by the cells
  // 5f S2 (13a55a2ed): + saved_at / saved_by (the stamp of the save that wrote source_rev), published_at (the projection's generated_at)
  // and published_rev (the version the app runs on: the projection's source_version, null when never projected)
  const cfgOut = (x) => (x.cfg ? { whatsapp_copy: { ...x.cfg.whatsapp_copy }, ready_time: { ...x.cfg.ready_time }, source_rev: x.cfg.rev, saved_at: x.cfg.saved_at || null, saved_by: x.cfg.saved_by || null, drift: x.cfg.drift, published_at: x.cfg.pub ? x.cfg.pub.at : null, published_rev: x.cfg.pub ? x.cfg.pub.rev : null }
    : { whatsapp_copy: null, ready_time: null, source_rev: null, saved_at: null, saved_by: null, drift: x.cfgDrift || 'unconfigured', published_at: null, published_rev: null });
  // platform-config/schema.js (5f 12-02, firm): exact key sets; JS .length; < > U+0000–U+001F U+007F refused; integer minutes; boolean
  // eslint-disable-next-line no-control-regex
  const BAD = /[<>\u0000-\u001F\u007F]/;
  const strOk = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && !BAD.test(v);
  const keysAre = (o, ks) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === ks.length && ks.every((k) => k in o);
  function sectionInvalid(section, v) {
    if (section === 'whatsapp_copy') {
      if (!keysAre(v, ['items_emoji', 'ready_line', 'ack_emoji'])) return 'whatsapp_copy';
      if (!strOk(v.items_emoji, 1, 8)) return 'whatsapp_copy.items_emoji';
      if (!strOk(v.ready_line, 1, 120)) return 'whatsapp_copy.ready_line';
      if (!strOk(v.ack_emoji, 0, 8)) return 'whatsapp_copy.ack_emoji';
      return null;
    }
    if (!keysAre(v, ['cold_start_min', 'has_items_schema'])) return 'ready_time';
    if (!Number.isSafeInteger(v.cold_start_min) || v.cold_start_min < 1 || v.cold_start_min > 180) return 'ready_time.cold_start_min';
    if (typeof v.has_items_schema !== 'boolean') return 'ready_time.has_items_schema';
    return null;
  }
  const branchOf = (rid) => { for (const b of st.brands.values()) { const x = b.branches.find((y) => y.rid === rid); if (x) return x; } return null; };
  const admitted = () => admins.includes(st.uid);
  // G6-b (5f PROVISIONAL 6c48938b5): a draft's token as P.draftToken mints it — d.{op}.{inc}.{version}; every draft rename rotates it
  const tokenOf = (x) => x.draft_token || (x.draft_token = `d.op_${x.rid}.1.1`);
  const rotate = (x) => { const v = Number(tokenOf(x).split('.').pop()) + 1; x.draft_token = `d.op_${x.rid}.1.${v}`; return x.draft_token; };
  const sameName = (a, b) => typeof a === 'string' && typeof b === 'string' && nameKey(a) === nameKey(b);   // Codex #851-1: the SERVER's nameKey (branches/rid-alloc.js), imported — accents, case, punctuation and spacing never make a name new
  const replay = (opId, payload) => {
    const prev = st.ops.get(opId);
    if (!prev) return null;
    return JSON.stringify(prev.payload) === JSON.stringify(payload) ? prev.out : no(409, 'op_conflict');
  };
  const h = {
    adminListBrands() { return ok({ brands: [...st.brands.values()].map((b) => (b.invalid ? { brand_id: b.id, invalid: true } : row(b))), next: null }); },
    adminGetBrand({ brand_id }) {
      const b = st.brands.get(brand_id); if (!b) return no(404, 'not_found');
      return { status: 200, body: { brand: { ...brandOut(b), projection: { ...b.projection } }, branches:   // 5f G6-b FINAL 9b3301034 (brand-reads.js:171): the DETAIL always states { published, at|null }; the list omits it (Codex #851-3)
       b.branches.map((x) => (x.lifecycle === 'retired' ? { rid: x.rid, lifecycle: 'retired', name: x.name === undefined ? null : x.name } : { rid: x.rid, name: x.name, lifecycle: x.lifecycle, is_founding: !b.ever_activated && b.founding === x.rid, ...(x.lifecycle === 'draft' ? { draft_token: tokenOf(x) } : { identity_version: x.identity_version || 1, location: x.location || { address_line: null, address_reference: null, hub: null, zone_radius_km: null }, off_since: x.off_since || null }), config: cfgOut(x) })),
        ...(b.invite ? { owner_invite: { name: b.invite.name, email_masked: mask(b.invite.email), status: b.invite.status, sent_at: b.invite.sent_at, accepted_at: b.invite.accepted_at || null, invite_rev: b.invite.rev } } : {}),
        team: { owners: b.owners, managers: b.managers, people: b.owners + b.managers }, ...(b.last_change ? { last_change: b.last_change } : {}) } };
    },
    adminGetReadiness({ brand_id, open, expected_generation }) {
      const b = st.brands.get(brand_id); if (!b) return no(404, 'not_found');
      if (!Array.isArray(open) || !open.length) return no(400, 'open_required');
      if (expected_generation !== b.generation) return no(409, 'stale');
      const closes = b.branches.filter((x) => x.lifecycle === 'active' && !open.includes(x.rid)).map((x) => x.rid);
      return { status: 200, body: { generation: b.generation, branches: open.map((rid) => ({ rid, items: itemsFor(b, rid) })), closes } };
    },
    adminCreateBrand(body) {
      const r = replay(body.op_id, body); if (r) return r;
      const name = String(body.name || '').trim();
      if (!name) return no(400, 'bad_name');
      if ([...st.brands.values()].some((x) => x.name.toLowerCase() === name.toLowerCase())) return no(409, 'name_taken');
      if (!/^\+504[3789]\d{7}$/.test(body.first_branch && body.first_branch.phone)) return no(400, 'bad_phone');
      const hrs = body.first_branch && body.first_branch.hours;
      if (!isObj(hrs) || ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].some((k) => !isObj(hrs[k]) || (hrs[k].open && !(hrs[k].start < hrs[k].end)))) return no(400, 'bad_hours');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.owner && body.owner.email)) return no(400, 'bad_email');
      let id = slug(name), n = 2; while (st.brands.has(id)) id = `${slug(name)}_${n++}`;
      const rid = `${id}_${slug(body.first_branch.name)}`;
      const b = { id, name, activation: 'off', ever_activated: false, generation: 1, owners: 0, members: 0, managers: 0, projection: { published: false, at: null },
        branches: [{ rid, name: body.first_branch.name, lifecycle: 'draft' }], founding: rid,
        invite: { id: `inv_${++st.invites}`, rev: 1, name: body.owner.name, email: body.owner.email, status: 'sent', sent_at: null },
        last_change: { by_name: null, at: now(), op: 'create_brand' } };
      st.brands.set(id, b);
      const out = ok({ brand_id: id, rid, draft_token: tokenOf(st.brands.get(id).branches[0]), invite: { invite_id: b.invite.id, invite_rev: b.invite.rev } });
      st.ops.set(body.op_id, { payload: body, out });
      return out;
    },
    adminMarkOwnerInviteSent({ brand_id, invite_rev, ok: sent }) {
      const b = st.brands.get(brand_id); if (!b || !b.invite) return no(404, 'not_found');
      if (invite_rev !== b.invite.rev) return no(409, 'stale');
      b.invite.status = sent === true ? 'sent' : 'failed'; b.invite.sent_at = sent === true ? now() : null;
      return ok({});
    },
    adminResendOwnerInvite({ brand_id, invite_rev }) {
      const b = st.brands.get(brand_id); if (!b || !b.invite) return no(404, 'not_found');
      if (b.invite.status === 'accepted') return no(409, 'already_accepted');
      if (invite_rev !== b.invite.rev) return no(409, 'stale');
      b.invite = { ...b.invite, id: `inv_${++st.invites}`, rev: b.invite.rev + 1, status: 'sent', sent_at: null };
      return ok({ invite_id: b.invite.id, invite_rev: b.invite.rev, email: b.invite.email });
    },
    adminActivateBrand({ brand_id, open, expected_generation }) {
      const b = st.brands.get(brand_id); if (!b) return no(404, 'not_found');
      if (!Array.isArray(open) || !open.length) return no(400, 'open_required');
      if (expected_generation !== b.generation) return no(409, 'stale');
      if (b.activation === 'on' || b.activation === 'legacy') return no(409, 'brand_already_on');
      if (!open.includes(b.branches[0].rid)) return no(400, 'open_required');
      const unmet = open.map((rid) => ({ rid, items: itemsFor(b, rid) })).filter((x) => x.items.some((i) => !i.ok));
      if (unmet.length) return no(409, 'not_ready', { generation: b.generation, branches: open.map((rid) => ({ rid, items: itemsFor(b, rid) })) });
      b.activation = 'on'; b.ever_activated = true; b.generation++;
      for (const x of b.branches) x.lifecycle = open.includes(x.rid) ? 'active' : (x.lifecycle === 'active' ? 'inactive' : x.lifecycle);
      b.last_change = { by_name: null, at: now(), op: 'activate_brand' };
      return ok({ generation: b.generation });
    },
    adminDeactivateBrand({ brand_id, expected_generation }) {
      const b = st.brands.get(brand_id); if (!b) return no(404, 'not_found');
      if (expected_generation !== b.generation) return no(409, 'stale');
      b.activation = 'off'; b.generation++;
      for (const x of b.branches) if (x.lifecycle === 'active') x.lifecycle = 'inactive';
      b.last_change = { by_name: null, at: now(), op: 'deactivate_brand' };
      return ok({ generation: b.generation });
    },
    // PROVISIONAL (5f S2 not built; body keys + refusals firm, success body NOT — the page re-reads)
    adminInitConfig(body) {
      if (!keysAre(body, ['rid', 'expected_rev', 'value']) || body.expected_rev !== null) return no(400, 'bad_request');
      const x = branchOf(body.rid); if (!x) return no(404, 'not_found');
      if (x.cfg) return no(409, 'stale');
      if (!keysAre(body.value, ['whatsapp_copy', 'ready_time'])) return no(400, 'bad_request', { field: 'value' });
      for (const s of ['whatsapp_copy', 'ready_time']) { const bad = sectionInvalid(s, body.value[s]); if (bad) return no(400, 'platform_config_invalid', { field: bad }); }
      x.cfg = { whatsapp_copy: { ...body.value.whatsapp_copy }, ready_time: { ...body.value.ready_time }, rev: 1, drift: st.publishNow ? 'in_sync' : 'behind', pub: st.publishNow ? { rev: 1, at: now() } : null };
      return { status: 200, body: { outcome: st.publishNow ? 'committed' : 'committed_publication_deferred' } };
    },
    adminSetConfigSection(body) {
      if (!keysAre(body, ['rid', 'section', 'value', 'expected_rev'])) return no(400, 'bad_request');
      if (!['whatsapp_copy', 'ready_time'].includes(body.section)) return no(400, 'bad_request');
      const x = branchOf(body.rid); if (!x) return no(404, 'not_found');
      if (!x.cfg) return no(409, 'init_required');
      if (body.expected_rev !== x.cfg.rev) return no(409, 'stale');
      const bad = sectionInvalid(body.section, body.value); if (bad) return no(400, 'platform_config_invalid', { field: bad });
      x.cfg = { ...x.cfg, [body.section]: { ...body.value }, rev: x.cfg.rev + 1, drift: st.publishNow ? 'in_sync' : 'behind' };
      if (st.publishNow) x.cfg.pub = { rev: x.cfg.rev, at: now() };   // a deferred save keeps the last projection (Codex #682-2)
      return { status: 200, body: { outcome: st.publishNow ? 'committed' : 'committed_publication_deferred' } };
    },
    // adminRename — 5f S3 925eb355f (brand + materialized branch, held by the [S3 REAL] cells) + the AGREED draft extension and
    // brand.projection (NOTE-5f-G6b-rename-wire-contract.md, 5f slice pending: re-pin to its FINAL). expected = brand generation | the
    // branch's integer identity version | a draft's draft_token string. 200 { ok, kind, id, version|generation, outcome }.
    adminRename(body) {
      // parse — 5f rename-writes.js parseRename (6c48938b5): the exact keys; a bad field is 400 { error: 'bad_request', field }
      const keys = Object.keys(body || {}).sort().join();
      if (keys !== 'expected,id,kind,name,op_id') return no(400, 'bad_request');
      const bad = (field) => ({ status: 400, body: { error: 'bad_request', field } });
      if (body.kind !== 'branch' && body.kind !== 'brand') return bad('kind');
      if (typeof body.id !== 'string' || !body.id) return bad('id');
      const name = typeof body.name === 'string' ? body.name : '';
      if (!name || name !== name.trim() || name.length > (body.kind === 'brand' ? 80 : 60)) return bad('name');
      const token = body.kind === 'branch' && typeof body.expected === 'string';
      if (token ? !/^d\.[A-Za-z0-9_.-]{1,200}$/.test(body.expected) : (!Number.isSafeInteger(body.expected) || body.expected < (body.kind === 'brand' ? 0 : 1))) return bad('expected');
      if (typeof body.op_id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.op_id)) return bad('op_id');
      // a completed request answers from its receipt whatever happened since (#823 P2); otherwise a missing target is 404 BEFORE op_conflict
      const prev = st.ops.get(body.op_id); if (prev && JSON.stringify(prev.payload) === JSON.stringify(body)) return prev.out;
      const behind = (b) => ({ published: false, at: b.projection && Number.isSafeInteger(b.projection.at) ? b.projection.at : null });   // #823 P3: the stored time stays
      let out;
      if (body.kind === 'brand') {
        const b = st.brands.get(body.id); if (!b) return no(404, 'not_found');
        if (prev) return no(409, 'op_conflict');
        if (body.expected !== b.generation) return no(409, 'stale');
        if (name === b.name) return no(409, 'noop');
        if ([...st.brands.values()].some((x) => x !== b && sameName(x.name, name))) return no(409, 'name_taken');
        b.name = name; b.generation++; b.projection = st.publishNow ? { published: true, at: now() } : behind(b);
        out = { ok: true, kind: 'brand', id: b.id, generation: b.generation };
      } else {
        const b = [...st.brands.values()].find((x) => x.branches.some((y) => y.rid === body.id && y.lifecycle !== 'retired')); if (!b) return no(404, 'not_found');
        if (prev) return no(409, 'op_conflict');
        const br = b.branches.find((y) => y.rid === body.id);
        const isDraft = br.lifecycle === 'draft';
        if (token !== isDraft) return no(409, 'stale_branch');   // a token on a materialized branch / a version on a draft: the screen is stale
        if (body.expected !== (isDraft ? tokenOf(br) : (br.identity_version || 1))) return no(409, 'stale_branch');   // stale before name_taken
        if (name === br.name) return no(409, 'noop');
        if (b.branches.some((y) => y !== br && y.lifecycle !== 'retired' && sameName(y.name, name))) return no(409, 'name_taken');
        br.name = name;
        if (isDraft) out = { ok: true, kind: 'branch', id: br.rid, draft_token: rotate(br) };   // no version; a draft is not in the projection
        else { br.identity_version = (br.identity_version || 1) + 1; b.projection = st.publishNow ? { published: true, at: now() } : behind(b); out = { ok: true, kind: 'branch', id: br.rid, version: br.identity_version }; }
      }
      const res = { status: 200, body: { ...out, outcome: st.publishNow || out.draft_token !== undefined ? 'committed' : 'committed_publication_deferred' } };
      st.ops.set(body.op_id, { payload: body, out: res });
      return res;
    },
    adminDeleteDraftBrand(body) {
      const r = replay(body.op_id, body); if (r) return r;
      const b = st.brands.get(body.brand_id); if (!b) return no(404, 'not_found');
      if (b.ever_activated) return no(409, 'ever_activated');
      if (body.expected_generation !== b.generation) return no(409, 'stale');
      if (chipOf(b) !== 'draft') return no(409, 'not_a_draft');
      st.brands.delete(b.id);
      const out = ok({});
      st.ops.set(body.op_id, { payload: body, out });
      return out;
    },
  };
  // one entry for the page's transport: (fnName, { params, body }) → { status, body }; 403 for a non-admin (the shared admit())
  function call(fn, { params = {}, body = {} } = {}) {
    st.calls.push({ fn, params, body });
    if (!admitted()) return no(403, 'not_authorized');
    if (!Object.prototype.hasOwnProperty.call(h, fn)) return null;
    return h[fn]({ ...params, ...body });
  }
  // test seams (state the cells set up; never reachable from the page)
  const seed = {
    brand({ id, name, activation = 'off', ever_activated = false, branches = [], owners = 0, members = 0, managers = 0, invite = null, generation = 1, ready_summary, invalid = false, founding = null, projection = { published: false, at: null } }) {   // default: never projected (no false «Publicado»)
      st.brands.set(id, { id, name, invalid, activation, ever_activated, generation, owners, members, managers, founding, projection: { ...projection }, branches: branches.map((x) => ({ ...x })),
        invite: invite ? { id: invite.id || 'inv_s', rev: invite.rev || 1, name: invite.name, email: invite.email, status: invite.status || 'sent', sent_at: invite.sent_at || null, accepted_at: invite.accepted_at || null } : null,
        ...(ready_summary !== undefined ? { ready_summary } : {}), last_change: null });
    },
    unmet(brandId, rid, map) { st.readiness.set(`${brandId}/${rid}`, map); },
    brandOf: (id) => st.brands.get(id),
    as(uid) { st.uid = uid; },
    publishNow(v) { st.publishNow = v; },
    config(rid, cfg) { const x = branchOf(rid); if (cfg && !cfg.whatsapp_copy) { x.cfg = null; x.cfgDrift = cfg.drift || 'unconfigured'; } else if (!cfg) x.cfg = null; else { const c = { rev: 1, drift: 'in_sync', ...cfg }; const pr = 'published_rev' in cfg ? cfg.published_rev : c.drift === 'in_sync' ? c.rev : null;
      delete c.published_rev; delete c.published_at; c.pub = pr ? { rev: pr, at: cfg.published_at || now() } : null; x.cfg = c; } },
    publish(brandId, { at = true } = {}) { const b = st.brands.get(brandId); b.projection = at ? { published: true, at: now() } : { published: true }; },
  };
  return { call, seed, state: st };
}
