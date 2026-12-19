'use strict';
// PLAN-portal-membership r3 §5.2 + OWNER DECISIONS (2026-10-19) — one-time invite LINKS the OWNER sends by WhatsApp (email
// later, once there is a domain). Only «Gerente de sucursal» is invited (one or more branches; the owner's «Puede editar el
// menú y los precios» toggle rides on the invite). There are no owner invites: ONE owner per brand, changed by CLI only.
//   member_invites/{inviteId} = { kind: 'manager', brandId, rids: [rid…], can_edit_menu, name, email, invited_by, created_at, expires_at,
//                                 state: 'open'|'consuming'|'consumed'|'cancelled'|'expired', consuming?: { by, at } }
// DELIVERY (owner change 2026-10-19): by EMAIL through Firebase Auth's built-in mailer — the owner's portal calls the client
// SDK's sendSignInLinkToEmail(invitee, { url: …/aceptar?invite=<inviteId>, handleCodeInApp: true }). RECIPIENT BINDING: the
// acceptor's VERIFIED token must carry email === invite.email and email_verified === true (email-link sign-in sets both), so a
// forwarded link is useless to any other account; a mismatch leaves the invite open (PLAN-portal-membership delta).
// inviteId is a 128-bit random token: the link IS the secret. Deny-all in rules (Admin only).
//
// ACCEPT:
//   1. a transaction on the invite: open + unexpired → consuming {by: uid, at}. consumed by the same uid → done.
//   2. mutateRoster with actor = the INVITER, re-validated NOW, and the inviteId: the roster transaction reads the
//      application marker INSIDE the transaction, so overlapping recoveries produce at most one grant and an
//      applied-then-revoked member is never re-granted. Inviter no longer authorized / location no longer a member → the
//      invite is cancelled.
//   3. the invite becomes consumed.
// RECOVERY (a crash between steps): a retry by the same uid of a `consuming` invite — inside the in-flight window
// (< INFLIGHT_MS since consuming.at) → explicit `pending`; otherwise the marker decides: present → consumed, no roster
// touch; absent → expiry re-checked, then step 2.
const crypto = require('crypto');
const F1 = require('../brands/brand-model');
const { refuseContext, isUid, resolveLocation } = require('./membership');
const { mutateRoster, INVITE_ID_RE, MAX_BRANCHES, NAME_MAX } = require('./roster');

const TTL_MS = 7 * 24 * 3600 * 1000;   // advisor ruling: single-use + 7-day expiry + owner revoke (the email-link mitigation)
const INFLIGHT_MS = 30 * 1000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,189}\.[^@\s.]{2,}$/;
// the invitee's display name as the owner typed it (PLAN-portal-team-invites G1): control / format characters (incl. zero-width
// and bidi) removed, whitespace collapsed, trimmed, 1–80 chars; anything else → null. Rendered only as text by the portal.
const normName = (n) => {
  if (typeof n !== 'string') return null;
  const s = n.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  return s.length >= 1 && s.length <= NAME_MAX ? s : null;
};
// the acceptor's verified email, or null — never a claim the client could write itself (Firebase sets both from the email link)
const verifiedEmail = (ctx) => (ctx && ctx.token && ctx.token.email_verified === true && typeof ctx.token.email === 'string' ? normEmail(ctx.token.email) : null);
const fail = (code) => ({ ok: false, code });
// the supersession key: one CURRENT invite per (brand, email) — sha256 so the roster node never stores the address itself
const emailKey = (email) => crypto.createHash('sha256').update(normEmail(email)).digest('hex');
const val = async (db, p) => (await db.ref(p).once('value')).val();

async function isOwner(db, brandId, uid) { return isObj(await val(db, `brand_members/${brandId}/owners/${uid}`)); }

async function createInvite(deps, ctx, { brandId, rids, can_edit_menu = false, email, name }) {
  const { db, now = () => Date.now(), randomToken } = deps;
  const refused = refuseContext(ctx); if (refused) return refused;
  if (!isUid(ctx.uid)) return fail('forbidden');
  if (!F1.isBrandId(brandId)) return fail('bad_brand');
  if (!Array.isArray(rids) || !rids.length || rids.length > MAX_BRANCHES || new Set(rids).size !== rids.length) return fail('bad_rids');
  if (typeof can_edit_menu !== 'boolean') return fail('bad_perms');
  const to = normEmail(email);
  if (!EMAIL_RE.test(to) || to.length > 254) return fail('bad_email');
  const who = normName(name);
  if (!who) return fail('bad_name');
  try {
    const rec = await val(db, `brands/${brandId}`);
    if (!rec || !F1.validateBrand(brandId, rec).ok) return fail('brand_invalid');
    if (!(await isOwner(db, brandId, ctx.uid))) return fail('forbidden');   // only the owner invites
    for (const rid of rids) {
      const loc = await resolveLocation(db, rid);
      if (loc.brandId !== brandId || (loc.state !== 'member' && loc.state !== 'staged')) return fail('location_not_member');   // O1b T1: a staged branch gets its team before opening
    }
    const id = randomToken();
    if (!INVITE_ID_RE.test(id)) return fail('unavailable');
    const at = now();
    const inv = { kind: 'manager', brandId, rids: [...rids].sort(), can_edit_menu, name: who, email: to, invited_by: ctx.uid, created_at: at, expires_at: at + TTL_MS, state: 'open' };
    await db.ref(`member_invites/${id}`).set(inv);
    // SUPERSESSION (codex build r1 P1-2): this invite becomes THE current one for that email — any predecessor stops granting
    const key = emailKey(to);
    const prev = await val(db, `brand_members/${brandId}/invites_current/${key}`);
    const cur = await mutateRoster({ db, now }, brandId, { kind: 'owner', uid: ctx.uid }, { type: 'set_invite_current', emailKey: key, inviteId: id });
    if (!cur.ok) {
      // The roster transaction can COMMIT and still report a failure (Codex #906): the answer alone does not say whether this
      // invite is registered. The roster pointer is the authority, so it is READ before anything is cancelled: pointing at this
      // invite ⇒ it IS the current one (registered: carry on as a success); pointing elsewhere or at nothing ⇒ it never was
      // (cancel it: never a live link the roster does not point at); unreadable ⇒ nothing is cancelled and the caller retries.
      let at;
      try { at = await val(db, `brand_members/${brandId}/invites_current/${key}`); } catch (_) { return fail('unavailable'); }
      if (at !== id) { await setState(db, id, ['open'], 'cancelled'); return fail(cur.code); }
    }
    if (typeof prev === 'string' && prev !== id && INVITE_ID_RE.test(prev)) { try { await setState(db, prev, ['open'], 'superseded'); } catch (_) { /* the pointer is authoritative */ } }
    return { ok: true, inviteId: id, expires_at: inv.expires_at, email: to, name: who };
  } catch (_) { return fail('unavailable'); }
}

async function cancelInvite(deps, ctx, inviteId) {
  const { db } = deps;
  const refused = refuseContext(ctx); if (refused) return refused;
  if (!INVITE_ID_RE.test(String(inviteId))) return fail('bad_invite');
  try {
    const inv = await val(db, `member_invites/${inviteId}`);
    if (!isObj(inv)) return fail('not_found');
    if (!(await isOwner(db, inv.brandId, ctx.uid))) return fail('forbidden');
    let st = null;
    await db.ref(`member_invites/${inviteId}/state`).transaction((cur) => { st = cur; if (cur === 'open') return 'cancelled'; return cur === null ? null : undefined; });
    if (st !== 'open') return fail(`not_open:${st}`);
    await mutateRoster({ db }, inv.brandId, { kind: 'owner', uid: ctx.uid }, { type: 'clear_invite_current', emailKey: emailKey(inv.email), inviteId });
    return { ok: true };
  } catch (_) { return fail('unavailable'); }
}

// REISSUE (codex build r1 P1-2): the same scope to the same email under a NEW link; the predecessor is superseded.
async function reissueInvite(deps, ctx, inviteId) {
  const { db } = deps;
  const refused = refuseContext(ctx); if (refused) return refused;
  if (!INVITE_ID_RE.test(String(inviteId))) return fail('bad_invite');
  let inv;
  try { inv = await val(db, `member_invites/${inviteId}`); } catch (_) { return fail('unavailable'); }
  if (!isObj(inv)) return fail('not_found');
  if (inv.state === 'consumed' || inv.state === 'consuming') return fail(`not_reissuable:${inv.state}`);
  const r = await createInvite(deps, ctx, { brandId: inv.brandId, rids: inv.rids, can_edit_menu: inv.can_edit_menu === true, email: inv.email, name: inv.name });
  if (r.ok) { try { await setState(db, inviteId, ['open', 'expired', 'cancelled'], 'superseded'); } catch (_) { /* the pointer is authoritative */ } }
  return r;
}

// ── THE OWNER INVITE (G6 S4 / B13: PLAN-5f-G6-B13-admin-cores r0 D-4, r1 §1, §2, §7) ───────────────────────────────────────────
// member_invites/{id} = { kind: 'owner', brandId, name, email, invited_by: 'sherpa_admin', created_at, expires_at, state } — no rids.
// A new brand has no owner to invite one, so these two are called ONLY by the Sherpa-admin cores (admin/owner-writes.js), which
// are platform-admin admitted; they take no request context and no merchant function reaches them. The roster pointer
// brand_members/{b}/owner_invite is the authority on which invite is current; `invite_rev` is its integer revision.
const PLATFORM = Object.freeze({ kind: 'platform' });
const SHERPA = 'sherpa_admin';
// the input mistakes of an owner { name, email }, as codes (the admin create answers them before anything is attempted)
const ownerInputErrors = (o) => { const e = []; const to = normEmail(o && o.email); if (!EMAIL_RE.test(to) || to.length > 254) e.push('bad_email'); if (!normName(o && o.name)) e.push('bad_name'); return e; };
// deps.proof (optional): the admin attempt's audit participant, stamped by the roster transaction that registers the invite
async function createOwnerInvite(deps, { brandId, email, name, expectedSeq }) {
  const { db, now = () => Date.now(), randomToken, proof = null } = deps;
  if (!F1.isBrandId(brandId)) return fail('bad_brand');
  const to = normEmail(email);
  if (!EMAIL_RE.test(to) || to.length > 254) return fail('bad_email');
  const who = normName(name);
  if (!who) return fail('bad_name');   // the owner's name, as a team invite's
  try {
    const rec = await val(db, `brands/${brandId}`);
    if (!rec || !F1.validateBrand(brandId, rec).ok) return fail('brand_invalid');
    const id = randomToken();
    if (!INVITE_ID_RE.test(id)) return fail('unavailable');
    const at = now();
    const inv = { kind: 'owner', brandId, name: who, email: to, invited_by: SHERPA, created_at: at, expires_at: at + TTL_MS, state: 'open' };
    const prev = await val(db, `brand_members/${brandId}/owner_invite/current`);
    await db.ref(`member_invites/${id}`).set(inv);
    const cur = await mutateRoster({ db, now, proof }, brandId, PLATFORM, { type: 'register_owner_invite', inviteId: id, emailKey: emailKey(to), expectedSeq });
    if (!cur.ok) {
      // The roster transaction can COMMIT and still report a failure (Codex #903 P2): the answer alone does not say whether this
      // invite is registered. The roster pointer is the authority, so it is READ before anything is cancelled: pointing at this
      // invite ⇒ it IS the current one (registered: success); pointing elsewhere or at nothing ⇒ it never was (cancel it: never a
      // live link the roster does not point at); unreadable ⇒ nothing is cancelled (an invite the roster does not point at grants
      // nothing, and one it does point at must stay open) and the caller retries.
      let at;
      try { at = await val(db, `brand_members/${brandId}/owner_invite`); } catch (_) { return fail('unavailable'); }
      if (!(isObj(at) && at.current === id)) { await setState(db, id, ['open'], 'cancelled'); return fail(cur.code); }
      if (!Number.isSafeInteger(at.seq)) return fail('unavailable');
      return { ok: true, inviteId: id, invite_rev: at.seq, expires_at: inv.expires_at, email: to };
    }
    if (typeof prev === 'string' && prev !== id && INVITE_ID_RE.test(prev)) { try { await setState(db, prev, ['open', 'expired', 'cancelled'], 'superseded'); } catch (_) { /* the pointer is authoritative */ } }
    return { ok: true, inviteId: id, invite_rev: expectedSeq + 1, expires_at: inv.expires_at, email: to };
  } catch (_) { return fail('unavailable'); }
}
// RESEND: the same person under a NEW link at the revision the admin screen read; the old link stops granting (the pointer moves).
// The reply carries the email and name for THAT response only (the admin's portal sends the email itself).
// G6 S5a «Corregir correo»: an optional email re-addresses the invite — validated exactly as at creation; the new invite node
// carries it and the roster pointer + its email key move to it in the SAME roster transaction (register_owner_invite), so the old
// link and the old address stop granting together. Absent ⇒ the address on record, as before.
async function resendOwnerInvite(deps, { brandId, expectedSeq, email }) {
  const { db } = deps;
  if (!F1.isBrandId(brandId)) return fail('bad_brand');
  if (email !== undefined && ownerInputErrors({ name: 'x', email }).includes('bad_email')) return fail('bad_email');
  let roster; let inv = null;
  try {
    if (!isObj(await val(db, `brands/${brandId}`))) return fail('not_found');
    roster = await val(db, `brand_members/${brandId}`);
    const oi = isObj(roster) && isObj(roster.owner_invite) ? roster.owner_invite : null;
    if (isObj(roster) && isObj(roster.owners) && Object.keys(roster.owners).length) return fail('already_accepted');
    if (!oi || !INVITE_ID_RE.test(String(oi.current))) return fail('not_found');
    if (oi.seq !== expectedSeq) return fail('stale');
    inv = await val(db, `member_invites/${oi.current}`);
  } catch (_) { return fail('unavailable'); }
  if (!isObj(inv) || inv.kind !== 'owner' || inv.brandId !== brandId) return fail('not_found');
  if (inv.state === 'consumed' || inv.state === 'consuming') return fail(`not_reissuable:${inv.state}`);
  const r = await createOwnerInvite(deps, { brandId, email: email !== undefined ? email : inv.email, name: inv.name, expectedSeq });
  return r.ok ? { ...r, name: normName(inv.name) } : (r.code === 'roster_not_empty' ? fail('already_accepted') : r);
}

async function setState(db, inviteId, from, to) {
  await db.ref(`member_invites/${inviteId}`).transaction((cur) => {
    if (cur === null) return null;
    if (!isObj(cur) || !from.includes(cur.state)) return undefined;
    return { ...cur, state: to };
  });
}

async function acceptInvite(deps, ctx, inviteId) {
  const { db, now = () => Date.now(), log = () => {} } = deps;
  const refused = refuseContext(ctx); if (refused) return refused;
  if (!isUid(ctx.uid)) return fail('forbidden');
  if (!INVITE_ID_RE.test(String(inviteId))) return fail('bad_invite');
  const uid = ctx.uid;
  const mail = verifiedEmail(ctx);
  if (!mail) return fail('email_unverified');
  const at = now();
  let step = null; let inv = null;
  try {
    await db.ref(`member_invites/${inviteId}`).transaction((cur) => {
      inv = cur; step = null;
      if (cur === null) return null;   // null-first: never abort on a possibly stale null
      if (!isObj(cur)) { step = 'invalid'; return undefined; }
      if (cur.email !== mail) { step = 'email_mismatch'; return undefined; }   // the recipient binding — the invite stays as it is
      if (cur.state === 'consumed') { step = cur.consuming && cur.consuming.by === uid ? 'done' : 'used'; return undefined; }
      if (cur.state === 'consuming') {
        if (!cur.consuming || cur.consuming.by !== uid) { step = 'used'; return undefined; }
        step = at - cur.consuming.at < INFLIGHT_MS ? 'pending' : 'recover';
        return undefined;
      }
      if (cur.state !== 'open') { step = cur.state || 'invalid'; return undefined; }
      if (!(cur.expires_at > at)) { step = 'expired'; return { ...cur, state: 'expired' }; }
      step = 'start';
      return { ...cur, state: 'consuming', consuming: { by: uid, at } };
    });
  } catch (_) { return fail('unavailable'); }
  if (inv === null || step === null) return fail('not_found');
  if (step === 'done') return { ok: true, outcome: 'consumed' };
  if (step === 'pending') return { ok: false, code: 'pending' };
  if (step !== 'start' && step !== 'recover') return fail(step === 'used' ? 'already_used' : step);
  try {
    if (step === 'recover') {
      // the marker decides FIRST: applied (even if since revoked) → finish, never touch the roster
      if (await val(db, `brand_members/${inv.brandId}/invite_applied/${inviteId}`)) {
        await setState(db, inviteId, ['consuming'], 'consumed');
        return { ok: true, outcome: 'consumed' };
      }
      if (!(inv.expires_at > at)) { await setState(db, inviteId, ['consuming'], 'expired'); return fail('expired'); }
    }
    if (inv.kind === 'owner') {   // G6 S4: the SAME verified-email binding above; the grant, the current-invite check and the marker are one roster transaction
      const who = normName(inv.name);
      if (inv.invited_by !== SHERPA || !F1.isBrandId(inv.brandId) || !who) { await setState(db, inviteId, ['consuming'], 'cancelled'); return fail('invalid'); }
      const g = await mutateRoster({ db, now, log }, inv.brandId, PLATFORM, { type: 'grant_owner_by_invite', uid, inviteId, profile: { name: who, email: inv.email } });
      if (!g.ok) {
        if (g.code === 'superseded') { await setState(db, inviteId, ['consuming'], 'superseded'); return fail('superseded'); }
        if (g.code === 'roster_not_empty' || g.code === 'brand_invalid') { await setState(db, inviteId, ['consuming'], 'cancelled'); return fail(g.code); }   // the brand has its owner / is gone: the invite dies
        return fail(g.code);   // unavailable etc.: left consuming → a later retry recovers via the marker
      }
      await setState(db, inviteId, ['consuming'], 'consumed');
      return { ok: true, outcome: g.outcome === 'already_applied' ? 'consumed' : 'granted' };
    }
    if (inv.kind !== 'manager' || !Array.isArray(inv.rids)) { await setState(db, inviteId, ['consuming'], 'cancelled'); return fail('invalid'); }
    const r = await mutateRoster({ db, now, log }, inv.brandId, { kind: 'owner', uid: inv.invited_by },
      { type: 'grant_manager', uid, rids: inv.rids, can_edit_menu: inv.can_edit_menu === true, inviteId, emailKey: emailKey(inv.email),
        ...(normName(inv.name) ? { profile: { name: normName(inv.name), email: inv.email } } : {}) });
    if (!r.ok) {
      if (r.code === 'superseded') { await setState(db, inviteId, ['consuming'], 'superseded'); return fail('superseded'); }   // a newer invite is current
      if (r.code === 'forbidden' || r.code === 'location_not_member' || r.code === 'brand_invalid') {
        await setState(db, inviteId, ['consuming'], 'cancelled');   // the inviter lost authority / scope gone: the invite dies
        return fail(r.code === 'forbidden' ? 'inviter_not_authorized' : r.code);
      }
      return fail(r.code);   // unavailable etc.: left consuming → a later retry recovers via the marker
    }
    await setState(db, inviteId, ['consuming'], 'consumed');
    return { ok: true, outcome: r.outcome === 'already_applied' ? 'consumed' : 'granted' };
  } catch (_) { return fail('unavailable'); }
}

// PREVIEW (PLAN-portal-team-invites T-c, advisor ruling) — what the /aceptar page shows BEFORE sign-in: «{Dueño} te invitó a
// {Marca} como Gerente de sucursal ({sucursales})». Unauthenticated, bound to the 128-bit inviteId (the link IS the secret),
// READ-ONLY. It returns EXACTLY { state, brand_name, branch_names, inviter_name } — no email, uid or timestamp. Every unknown /
// malformed / nonexistent id, and the write flag being off, give ONE uniform not-found (no existence oracle). Display names
// come from identity only (restaurants/{rid}/identity/name); a missing one is null.
const identityName = async (db, rid) => { const v = (await db.ref(`restaurants/${rid}/identity/name`).once('value')).val(); return typeof v === 'string' && v.trim() ? v.trim() : null; };
async function invitePreview(deps, inviteId) {
  const { db, now = () => Date.now() } = deps;
  const NOT_FOUND = fail('not_found');
  if (typeof inviteId !== 'string' || !INVITE_ID_RE.test(inviteId)) return NOT_FOUND;
  let inv;
  try { inv = await val(db, `member_invites/${inviteId}`); } catch (_) { return fail('unavailable'); }
  const ownerKind = isObj(inv) && inv.kind === 'owner' && inv.invited_by === SHERPA && F1.isBrandId(inv.brandId);
  if (!ownerKind && (!isObj(inv) || inv.kind !== 'manager' || !F1.isBrandId(inv.brandId) || !Array.isArray(inv.rids))) return NOT_FOUND;
  const t = now();
  const state = inv.state === 'open' ? (inv.expires_at > t ? 'open' : 'expired')
    : inv.state === 'consuming' || inv.state === 'consumed' ? 'used'
      : ['expired', 'cancelled', 'superseded'].includes(inv.state) ? inv.state : null;
  if (!state) return NOT_FOUND;
  if (ownerKind) {   // «Sos el dueño de {marca}»: the name from the BRAND record (never from the invite); no email, no inviter, no branches
    try {
      const n = await val(db, `brands/${inv.brandId}/name`);
      return { ok: true, kind: 'owner', state, brand_name: typeof n === 'string' && n.trim() ? n.trim() : null };
    } catch (_) { return fail('unavailable'); }
  }
  try {
    const brand_name = await identityName(db, inv.brandId);
    const branch_names = (await Promise.all(inv.rids.filter((r) => F1.isBrandId(r)).map((r) => identityName(db, r)))).filter(Boolean);
    const prof = isUid(inv.invited_by) ? await val(db, `brand_members/${inv.brandId}/profiles/${inv.invited_by}`) : null;
    const inviter_name = isObj(prof) && typeof prof.name === 'string' && prof.name.trim() ? prof.name.trim() : null;
    return { ok: true, state, brand_name, branch_names, inviter_name };
  } catch (_) { return fail('unavailable'); }
}

module.exports = { createInvite, cancelInvite, reissueInvite, acceptInvite, invitePreview, createOwnerInvite, resendOwnerInvite, ownerInputErrors, normEmail, PLATFORM, emailKey, normName, TTL_MS, INFLIGHT_MS };
