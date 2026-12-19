'use strict';
// PLAN-portal-membership r3 §5.1 + OWNER DECISIONS (2026-10-19) — the ONE membership writer.
//   ONE owner per brand (no co-owners). The owner is set by the cutover's bootstrap_owner and changed only by the platform's
//   transfer_owner — both CLI-only. The owner invites «Gerente de sucursal» users (one or more branches each; several managers
//   per branch allowed), revokes them, and toggles their «Puede editar el menú y los precios» — ONE per-manager setting at
//   brand_members/{b}/manager_perms/{uid} (codex build r1 P2-3: never per branch; an acceptance applies the CURRENT setting,
//   the invite's value only seeds a manager who has none).
// SUPERSESSION (codex build r1 P1-2): brand_members/{b}/invites_current/{sha256(email)} names the ONE current invite for that
//   email; creating / reissuing an invite moves it, and an invite grant applies only while it is current — checked INSIDE the
//   same transaction as the grant, so a superseded invite can never (re)grant.
// Every write (CLI, the team cores, invite acceptance) is ONE transaction on brand_members/{brandId}:
//   - the actor's authority is re-validated INSIDE the transaction (the brand's owner for team ops; the CLI operator trusted);
//   - an invite's application marker invite_applied/{inviteId} is read INSIDE every grant transaction: present → NO mutation
//     (already_applied), so a recovered invite never re-grants a manager who was revoked after it applied;
//   - exactly ONE owner after every operation.
// Target scope is checked BEFORE the transaction (brand record, each branch a current member); a retirement or identity change
// is an owner-run CLI never run concurrently with membership writes (PLAN §5.1). member_of (DISCOVERY ONLY) is updated AFTER
// commit, best effort; reconcile repairs it. A revoke is effective at commit.
// RTDB transactions may run first against a stale null: a denial or no-op on null proposes null (never aborts), so RTDB
// re-runs with the real value when one exists ([[rtdb-transaction-null-first-run]]).
const F1 = require('../brands/brand-model');
const { resolveLocation, isUid } = require('./membership');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
// G6 S4 / B13 (PLAN-5f-G6-B13-admin-cores r1 §1, §7) — THE OWNER INVITE. A new brand has no owner yet, so these three ops run ONLY for
// the server-built actor { kind: 'platform' } (the Sherpa-admin create / resend / sent-mark cores and the invite-acceptance core
// construct it; no request field and no merchant endpoint can), and that actor runs nothing else:
//   register_owner_invite  { inviteId, emailKey, expectedSeq }  a roster with ZERO owners only; becomes THE current owner invite
//   mark_owner_invite_sent { inviteId, sent, expectedSeq }      whether the admin's portal got the email out
//   grant_owner_by_invite  { uid, inviteId, profile }           the grant, the current-invite check and the applied marker: ONE transaction
// owner_invite = { current, email_key, seq, sent?: { ok, at } } — `seq` is the invite REVISION the admin screens carry: an integer
// that moves with every registration, sent mark and acceptance, and holds no secret (the invite id never leaves this node).
const PLATFORM_OPS = Object.freeze(['register_owner_invite', 'mark_owner_invite_sent', 'grant_owner_by_invite']);
const OPS = Object.freeze(['bootstrap_owner', 'transfer_owner', 'set_owner_profile', 'grant_manager', 'revoke_manager', 'set_manager_perms', 'update_manager', 'set_invite_current', 'clear_invite_current', ...PLATFORM_OPS]);
const EMAIL_KEY_RE = /^[0-9a-f]{64}$/;
const INVITE_OPS = Object.freeze(['set_invite_current', 'clear_invite_current']);   // built by invites.js only (owner actor)
// What the team cores (the portal) may ever ask for. bootstrap_owner / transfer_owner are platform CLI only and NOT here.
const CALLABLE_OPS = Object.freeze(['grant_manager', 'revoke_manager', 'set_manager_perms', 'update_manager']);
const CLI_ONLY_OPS = Object.freeze(['bootstrap_owner', 'transfer_owner', 'set_owner_profile']);
const INVITE_ID_RE = /^[A-Za-z0-9_-]{22,64}$/;
const MAX_BRANCHES = 50;
// a member's display profile {name, email} (PLAN-portal-team-invites G1): written ONLY from an accepted invite, inside the grant
const NAME_MAX = 80;
const isProfile = (p) => isObj(p) && typeof p.name === 'string' && p.name.length >= 1 && p.name.length <= NAME_MAX
  && typeof p.email === 'string' && p.email.length >= 3 && p.email.length <= 254 && Object.keys(p).length === 2;

const fail = (code) => ({ ok: false, code });

// Pre-transaction validation of the target scope (operation-specific).
async function validateTarget(db, brandId, op) {
  if (!F1.isBrandId(brandId)) return fail('bad_brand');
  if (!OPS.includes(op.type)) return fail('bad_op');
  if (INVITE_OPS.includes(op.type)) {
    if (!EMAIL_KEY_RE.test(String(op.emailKey)) || !INVITE_ID_RE.test(String(op.inviteId))) return fail('bad_invite');
  } else if (op.type === 'register_owner_invite' || op.type === 'mark_owner_invite_sent') {
    if (!INVITE_ID_RE.test(String(op.inviteId)) || !Number.isSafeInteger(op.expectedSeq) || op.expectedSeq < 0) return fail('bad_invite');
    if (op.type === 'register_owner_invite' ? !EMAIL_KEY_RE.test(String(op.emailKey)) : typeof op.sent !== 'boolean') return fail('bad_invite');
  } else if (!isUid(op.uid)) return fail('bad_uid');
  if (op.type === 'grant_owner_by_invite' && !INVITE_ID_RE.test(String(op.inviteId))) return fail('bad_invite');
  if (op.type === 'grant_manager' && op.inviteId !== undefined && !EMAIL_KEY_RE.test(String(op.emailKey))) return fail('bad_invite');
  if (op.inviteId !== undefined && !INVITE_ID_RE.test(String(op.inviteId))) return fail('bad_invite');
  const rec = (await db.ref(`brands/${brandId}`).once('value')).val();
  if (!rec || !F1.validateBrand(brandId, rec).ok) return fail('brand_invalid');
  // a profile rides ONLY on an accepted invite's grant, a transfer, or the CLI's set_owner_profile (owner ruling 2026-10-20: the
  // owner's NAME is required — «{Dueño} te invitó…»); transfer / set_owner_profile REQUIRE it
  if (op.profile !== undefined && !((op.type === 'grant_manager' && op.inviteId) || op.type === 'bootstrap_owner' || op.type === 'transfer_owner' || op.type === 'set_owner_profile' || op.type === 'grant_owner_by_invite')) return fail('bad_profile');
  if (op.profile !== undefined && !isProfile(op.profile)) return fail('bad_profile');
  if ((op.type === 'bootstrap_owner' || op.type === 'transfer_owner' || op.type === 'set_owner_profile' || op.type === 'grant_owner_by_invite') && op.profile === undefined) return fail('bad_profile');   // every ownership grant carries the owner's name (codex T-c build r1)
  if (op.type === 'update_manager') {   // the owner's «Editar»: the FULL new branch set + the menu permission, one transaction
    if (!Array.isArray(op.rids) || !op.rids.length || op.rids.length > MAX_BRANCHES || new Set(op.rids).size !== op.rids.length) return fail('bad_rids');
    if (typeof op.can_edit_menu !== 'boolean') return fail('bad_perms');
    // PAYOUTS S11 C1 (PLAN-payouts-s11 r1 (a')): the owner's payouts.read toggle rides «Editar» — OPTIONAL; absent = keep the current value
    if (op.can_read_payouts !== undefined && typeof op.can_read_payouts !== 'boolean') return fail('bad_perms');
    // codex build r1 P2: only the branches being ADDED must be current members; a RETAINED grant (even of a since-retired
    // branch) passes, so a menu-permission-only change never fails on a retired branch. The added set is re-checked against
    // the roster INSIDE the transaction (applyOp: an add that was not validated here → location_not_member).
    const managers = (await db.ref(`brand_members/${brandId}/managers`).once('value')).val() || {};
    const held = new Set(Object.keys(managers).filter((rid) => isObj(managers[rid]) && isObj(managers[rid][op.uid])));
    const validated = [];
    for (const rid of op.rids) {
      if (held.has(rid)) continue;
      const loc = await resolveLocation(db, rid);
      if (loc.brandId !== brandId || (loc.state !== 'member' && loc.state !== 'staged')) return fail('location_not_member');   // an ADDED branch: a CURRENT member (or staged, O1b T1)
      validated.push(rid);
    }
    return { ok: true, validatedAdds: validated };
  }
  if (op.type === 'grant_manager') {
    if (!Array.isArray(op.rids) || !op.rids.length || op.rids.length > MAX_BRANCHES || new Set(op.rids).size !== op.rids.length) return fail('bad_rids');
    if (op.can_edit_menu !== undefined && typeof op.can_edit_menu !== 'boolean') return fail('bad_perms');
    for (const rid of op.rids) {
      const loc = await resolveLocation(db, rid);
      if (loc.brandId !== brandId || (loc.state !== 'member' && loc.state !== 'staged')) return fail('location_not_member');   // grant: CURRENT members (or staged, O1b T1)
    }
  }
  if (op.type === 'revoke_manager' && op.rid !== undefined && !F1.isBrandId(op.rid)) return fail('bad_rid');   // works after retirement
  if (op.type === 'set_manager_perms' && typeof op.can_edit_menu !== 'boolean') return fail('bad_perms');
  return { ok: true };
}

// The pure roster mutation, run inside the transaction. → { next | undefined, outcome, code, touched }
function applyOp(cur, actor, op, now) {
  if (isClosed(cur)) return { code: 'brand_closing' };   // B13 S5b: a deleted brand's roster — no op ever applies again
  const r = isObj(cur) ? clone(cur) : {};
  const owners = isObj(r.owners) ? r.owners : {};
  const managers = isObj(r.managers) ? r.managers : {};
  const perms = isObj(r.manager_perms) ? r.manager_perms : {};
  const current = isObj(r.invites_current) ? r.invites_current : {};
  const profiles = isObj(r.profiles) ? r.profiles : {};
  const platformOp = PLATFORM_OPS.includes(op.type);
  if (actor.kind !== 'owner' && actor.kind !== 'cli' && actor.kind !== 'platform') return { code: 'forbidden' };
  if ((actor.kind === 'platform') !== platformOp) return { code: 'forbidden' };   // the platform actor runs the owner-invite ops, and ONLY they run for it
  if (actor.kind === 'owner' && !isObj(owners[actor.uid])) return { code: 'forbidden' };
  if (actor.kind !== 'cli' && CLI_ONLY_OPS.includes(op.type)) return { code: 'forbidden' };
  if (op.type === 'grant_manager' && op.inviteId) {
    if (isObj(r.invite_applied) && r.invite_applied[op.inviteId]) return { outcome: 'already_applied' };
    if (current[op.emailKey] !== op.inviteId) return { code: 'superseded' };   // only the CURRENT invite for that email grants
  }
  const by = actor.kind === 'cli' ? `cli:${actor.operator}` : actor.kind === 'platform' ? 'platform' : actor.uid;
  const oi = isObj(r.owner_invite) ? { ...r.owner_invite } : null;   // the owner invite: { current, email_key, seq, sent? }
  const seq = oi && Number.isSafeInteger(oi.seq) ? oi.seq : 0;
  let changed = false; const touched = { added: [], removed: [], prevOwner: null };
  switch (op.type) {
    case 'bootstrap_owner': {
      const cur0 = Object.keys(owners);
      if (cur0.length) return cur0.length === 1 && cur0[0] === op.uid ? { outcome: 'noop' } : { code: 'roster_not_empty' };
      owners[op.uid] = { granted_at: now, granted_by: by }; profiles[op.uid] = { name: op.profile.name, email: op.profile.email }; changed = true; break;
    }
    case 'transfer_owner': {
      const cur0 = Object.keys(owners);
      if (cur0.length === 1 && cur0[0] === op.uid) return { outcome: 'noop' };
      touched.prevOwner = cur0.length === 1 ? cur0[0] : null;
      for (const k of cur0) { delete owners[k]; if (k !== op.uid && !Object.values(managers).some((m) => isObj(m) && isObj(m[k]))) delete profiles[k]; }
      owners[op.uid] = { granted_at: now, granted_by: by }; profiles[op.uid] = { name: op.profile.name, email: op.profile.email }; changed = true; break;
    }
    case 'set_owner_profile': {   // the CLI names the CURRENT owner (cutover backfill / correction); same txn as the roster
      if (!isObj(owners[op.uid])) return { code: 'not_owner' };
      if (JSON.stringify(profiles[op.uid]) !== JSON.stringify(op.profile)) { profiles[op.uid] = { name: op.profile.name, email: op.profile.email }; changed = true; }
      break;
    }
    case 'grant_manager':
      for (const rid of op.rids) {
        const m = isObj(managers[rid]) ? managers[rid] : {};
        if (!isObj(m[op.uid])) { m[op.uid] = { granted_at: now, granted_by: by }; managers[rid] = m; touched.added.push(rid); changed = true; }
      }
      // ONE per-manager setting: an existing one is the CURRENT owner decision and wins; the op's value only seeds a new manager
      if (!isObj(perms[op.uid])) { perms[op.uid] = { can_edit_menu: op.can_edit_menu === true }; changed = true; }
      if (op.profile && JSON.stringify(profiles[op.uid]) !== JSON.stringify(op.profile)) { profiles[op.uid] = { name: op.profile.name, email: op.profile.email }; changed = true; }
      break;
    case 'revoke_manager':
      for (const rid of Object.keys(managers)) {
        if (op.rid !== undefined && rid !== op.rid) continue;
        const m = isObj(managers[rid]) ? managers[rid] : {};
        if (isObj(m[op.uid])) { delete m[op.uid]; touched.removed.push(rid); changed = true; if (Object.keys(m).length) managers[rid] = m; else delete managers[rid]; }
      }
      // no branch left → the per-manager setting goes too (a later invite seeds a fresh one)
      if (!Object.values(managers).some((m) => isObj(m) && isObj(m[op.uid]))) {
        if (isObj(perms[op.uid])) { delete perms[op.uid]; changed = true; }
        if (isObj(profiles[op.uid]) && !isObj(owners[op.uid])) { delete profiles[op.uid]; changed = true; }   // the profile leaves with the last branch — unless the uid still OWNS the brand
      }
      break;
    case 'update_manager': {
      if (!Object.values(managers).some((m) => isObj(m) && isObj(m[op.uid]))) return { code: 'not_a_manager' };
      const want = new Set(op.rids);
      for (const rid of Object.keys(managers)) {
        const m = isObj(managers[rid]) ? managers[rid] : {};
        if (isObj(m[op.uid]) && !want.has(rid)) { delete m[op.uid]; touched.removed.push(rid); changed = true; if (Object.keys(m).length) managers[rid] = m; else delete managers[rid]; }
      }
      for (const rid of op.rids) {
        const m = isObj(managers[rid]) ? managers[rid] : {};
        if (!isObj(m[op.uid])) {
          if (!(op._validatedAdds || []).includes(rid)) return { code: 'location_not_member' };   // added since the pre-check: not validated
          m[op.uid] = { granted_at: now, granted_by: by }; managers[rid] = m; touched.added.push(rid); changed = true;
        }
      }
      // MERGE, never replace (PAYOUTS S11 C1): a per-manager setting this op does not name is kept as it is
      if (!isObj(perms[op.uid]) || perms[op.uid].can_edit_menu !== op.can_edit_menu) { perms[op.uid] = { ...(isObj(perms[op.uid]) ? perms[op.uid] : {}), can_edit_menu: op.can_edit_menu }; changed = true; }
      if (op.can_read_payouts !== undefined && perms[op.uid].can_read_payouts !== op.can_read_payouts) { perms[op.uid] = { ...perms[op.uid], can_read_payouts: op.can_read_payouts }; changed = true; }
      break;
    }
    case 'set_manager_perms': {
      if (!Object.values(managers).some((m) => isObj(m) && isObj(m[op.uid]))) return { code: 'not_a_manager' };
      if (!isObj(perms[op.uid]) || perms[op.uid].can_edit_menu !== op.can_edit_menu) { perms[op.uid] = { ...(isObj(perms[op.uid]) ? perms[op.uid] : {}), can_edit_menu: op.can_edit_menu }; changed = true; }   // merge (S11 C1)
      break;
    }
    case 'set_invite_current':   // a new / reissued invite becomes THE current one for that email (any predecessor is superseded)
      if (current[op.emailKey] !== op.inviteId) { current[op.emailKey] = op.inviteId; changed = true; }
      break;
    case 'clear_invite_current':   // a cancel: only if it is still the current one
      if (current[op.emailKey] === op.inviteId) { delete current[op.emailKey]; changed = true; }
      break;
    case 'register_owner_invite': {
      if (Object.keys(owners).length) return { code: 'roster_not_empty' };   // an owned brand takes no owner invite, ever
      if (oi && oi.current === op.inviteId && oi.email_key === op.emailKey) return { outcome: 'noop' };   // the same registration again
      if (seq !== op.expectedSeq) return { code: 'stale' };
      r.owner_invite = { current: op.inviteId, email_key: op.emailKey, seq: seq + 1 }; changed = true; break;   // a sent mark belongs to the invite it was made for: gone
    }
    case 'mark_owner_invite_sent': {
      if (Object.keys(owners).length) return { code: 'roster_not_empty' };
      if (!oi || oi.current !== op.inviteId) return { code: 'superseded' };
      if (seq !== op.expectedSeq) return { code: 'stale' };
      r.owner_invite = { ...oi, seq: seq + 1, sent: { ok: op.sent, at: now } }; changed = true; break;
    }
    case 'grant_owner_by_invite': {
      const applied = isObj(r.invite_applied) ? r.invite_applied[op.inviteId] : null;
      if (isObj(applied) && applied.uid === op.uid && isObj(owners[op.uid])) return { outcome: 'already_applied' };   // a replay of THIS grant
      if (Object.keys(owners).length) return { code: 'roster_not_empty' };   // one owner, and never a second through an invite
      if (!oi || oi.current !== op.inviteId) return { code: 'superseded' };   // only the CURRENT owner invite grants
      owners[op.uid] = { granted_at: now, granted_by: by }; profiles[op.uid] = { name: op.profile.name, email: op.profile.email };
      r.invite_applied = isObj(r.invite_applied) ? r.invite_applied : {};
      r.invite_applied[op.inviteId] = { uid: op.uid, at: now };   // the application marker: the SAME transaction as the grant (kept forever)
      const { sent: _sent, ...rest } = oi; r.owner_invite = { ...rest, seq: seq + 1 };
      changed = true; break;
    }
    default: return { code: 'bad_op' };
  }
  if (op.type === 'grant_manager' && op.inviteId) {   // the application marker lands in the SAME transaction as the grant (kept forever)
    r.invite_applied = isObj(r.invite_applied) ? r.invite_applied : {};
    r.invite_applied[op.inviteId] = { uid: op.uid, at: now };
    changed = true;
  }
  if (!changed) return { outcome: 'noop' };
  // exactly ONE owner, always — except the two owner-invite steps that precede the first owner, on a roster that has none
  const preOwner = (op.type === 'register_owner_invite' || op.type === 'mark_owner_invite_sent') && Object.keys(owners).length === 0;
  if (!preOwner && Object.keys(owners).length !== 1) return { code: 'owner_count' };
  if (Object.keys(owners).length) r.owners = owners; else delete r.owners;
  if (Object.keys(managers).length) r.managers = managers; else delete r.managers;
  if (Object.keys(perms).length) r.manager_perms = perms; else delete r.manager_perms;
  if (Object.keys(current).length) r.invites_current = current; else delete r.invites_current;
  if (Object.keys(profiles).length) r.profiles = profiles; else delete r.profiles;
  return { next: r, outcome: 'applied', touched };
}

// B13 S5b (plan r2 §2) — THE PERMANENT TOMBSTONE of a deleted brand's roster. ONE transaction replaces the whole node by
//   { _closed: true, closed_at, pending? }
// owners, managers, permissions, profiles, the invite pointers and the applied markers all go in that write, and from then on every
// roster op refuses `brand_closing` (applyOp, first line) — a grant or a registration that was validated earlier and arrives late
// finds the tombstone, never an empty node it could rebuild. It is never removed: the brand id is retired, nothing needs the key again.
// `pending` = what the SAME transaction read and the caller still has to clean outside this node (the discovery index of every
// member, every invite the roster named): kept on the tombstone until settleClosedRoster has done it, so a crash in between resumes
// from the node itself. Readers of the forward grants (owners/{uid}, managers/{rid}/{uid}) find none: no access, no listing.
const isClosed = (cur) => isObj(cur) && cur._closed === true;
function pendingOf(brandId, cur) {
  const r = isObj(cur) ? cur : {};
  const index = {}; const invites = {};
  for (const uid of Object.keys(isObj(r.owners) ? r.owners : {})) index[`member_of/${uid}/brands/${brandId}`] = true;
  for (const [rid, m] of Object.entries(isObj(r.managers) ? r.managers : {})) for (const uid of Object.keys(isObj(m) ? m : {})) index[`member_of/${uid}/locations/${rid}`] = true;
  for (const id of Object.values(isObj(r.invites_current) ? r.invites_current : {})) if (typeof id === 'string' && INVITE_ID_RE.test(id)) invites[id] = true;
  if (isObj(r.owner_invite) && typeof r.owner_invite.current === 'string' && INVITE_ID_RE.test(r.owner_invite.current)) invites[r.owner_invite.current] = true;
  const index_paths = Object.keys(index).sort();
  return { ...(index_paths.length ? { index_paths } : {}), ...(Object.keys(invites).length ? { invites } : {}) };
}
// → the tombstone as it stands (with what is still pending)
async function closeRoster(db, brandId, at) {
  const r = await db.ref(`brand_members/${brandId}`).transaction((cur) => {
    if (isClosed(cur)) return undefined;
    const pending = pendingOf(brandId, cur);
    return { _closed: true, closed_at: at, ...(Object.keys(pending).length ? { pending } : {}) };
  });
  const node = r.snapshot.val();
  if (!isClosed(node)) throw new Error('roster: the tombstone did not commit');
  return node;
}
// the cleanup the tombstone still names: the members' discovery index, the invites (an open one is cancelled; its acceptance could
// not grant anyway), then `pending` is dropped. Idempotent; each write is its own.
async function settleClosedRoster(db, brandId) {
  const node = (await db.ref(`brand_members/${brandId}`).once('value')).val();
  if (!isClosed(node)) throw new Error('roster: not closed');
  const pending = isObj(node.pending) ? node.pending : {};
  // one removal per index entry (each idempotent: a resumed delete repeats them)
  for (const p of (Array.isArray(pending.index_paths) ? pending.index_paths : [])) if (typeof p === 'string' && p.startsWith('member_of/')) await db.ref(p).remove();
  for (const id of Object.keys(isObj(pending.invites) ? pending.invites : {})) {
    await db.ref(`member_invites/${id}/state`).transaction((cur) => (cur === 'open' ? 'cancelled' : (cur === null ? null : undefined)));
  }
  await db.ref(`brand_members/${brandId}`).transaction((cur) => { if (!isClosed(cur) || cur.pending === undefined) return cur === null ? null : undefined; const next = { ...cur }; delete next.pending; return next; });
  return true;
}

function indexUpdate(brandId, op, touched) {
  const u = {}; const id = op.uid;
  if (op.type === 'bootstrap_owner' || op.type === 'transfer_owner' || op.type === 'grant_owner_by_invite') {
    u[`member_of/${id}/brands/${brandId}`] = 'owner';
    if (touched.prevOwner && touched.prevOwner !== id) u[`member_of/${touched.prevOwner}/brands/${brandId}`] = null;
  }
  for (const rid of touched.added) u[`member_of/${id}/locations/${rid}`] = 'manager';
  for (const rid of touched.removed) u[`member_of/${id}/locations/${rid}`] = null;
  return Object.keys(u).length ? u : null;
}

// → { ok: true, outcome: 'applied'|'noop'|'already_applied' } | { ok: false, code }
// deps.proof (optional; a Sherpa-admin call's audit participant, admin/audit-proof.js proofFor): the attempt's proof is stamped on
// the roster node in THIS transaction, with the owner-invite revision before and after; a void there ⇒ audit_voided, nothing written.
async function mutateRoster(deps, brandId, actor, op) {
  const { db, now = () => Date.now(), log = () => {}, proof = null } = deps;
  const seqOf = (node) => (isObj(node) && isObj(node.owner_invite) && Number.isSafeInteger(node.owner_invite.seq) ? node.owner_invite.seq : 0);
  if (!actor || (actor.kind === 'owner' && !isUid(actor.uid)) || (actor.kind === 'cli' && !actor.operator) || !['owner', 'cli', 'platform'].includes(actor.kind)) return fail('forbidden');
  let v;
  try { v = await validateTarget(db, brandId, op); } catch (_) { return fail('unavailable'); }
  if (!v.ok) return v;
  const at = now();
  let res = null;
  let tx;
  try {
    tx = await db.ref(`brand_members/${brandId}`).transaction((cur) => {
      if (proof && proof.state(cur) === 'void') { res = { code: 'audit_voided' }; return cur === null ? null : undefined; }
      res = applyOp(cur, actor, v.validatedAdds ? { ...op, _validatedAdds: v.validatedAdds } : op, at);
      if (res.next && proof) res.next = proof.stamp(res.next, cur, { prior_rev: seqOf(cur), new_rev: seqOf(res.next) });
      if (res.next) return res.next;
      return cur === null ? null : undefined;   // never abort on a (possibly stale) null — propose null, RTDB re-runs if needed
    });
  } catch (_) { return fail('unavailable'); }
  if (!res) return fail('unavailable');
  if (res.code) return fail(res.code);
  if (res.next && !(tx && tx.committed)) return fail('unavailable');
  if (res.outcome === 'applied') {
    const idx = indexUpdate(brandId, op, res.touched);
    if (idx) { try { await db.ref().update(idx); } catch (_) { log('member_of_update_failed', { brandId, type: op.type }); } }   // reconcile repairs
  }
  return { ok: true, outcome: res.outcome };
}

module.exports = { isClosed, closeRoster, settleClosedRoster, mutateRoster, applyOp, validateTarget, indexUpdate, isProfile, OPS, CALLABLE_OPS, CLI_ONLY_OPS, INVITE_OPS, PLATFORM_OPS, INVITE_ID_RE, EMAIL_KEY_RE, MAX_BRANCHES, NAME_MAX };
