'use strict';
// PAYOUTS S11 C1 (PLAN-payouts-s11 r1 §1, r2 §A, r3; Ruling A, DECISIONS 2026-11-28: ONE payouts.read permission from Equipos, the
// whole-payee statement) — WHO holds payouts.read at ONE branch. The location capability table (access/membership.js) is NOT extended
// (r2 §A / Codex #585 P3): this module reads the facts + state resolveAccess already returns, unchanged, plus — for a manager only — the
// ONE leaf brand_members/{b}/manager_perms/{uid}/can_read_payouts (written only by the owner's «Editar», roster update_manager; absent =
// false). A failed read is `unavailable` (503), never a lower answer.
//   owner  at a MEMBER branch                      ⇒ holds (role owner)
//   owner  at a RETIRED branch                     ⇒ holds (role owner) — history read-only, like stats.read (advisor 12-02)
//   manager at a MEMBER branch WITH the key = true ⇒ holds (role manager)
//   anything else (staged, unknown, dispatcher, staff, a manager without the key, a manager of a retired branch) ⇒ not held
const { resolveAccess } = require('../access/membership');

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NOT = Object.freeze({ holds: false, role: null });

// pure: an access result (resolveAccess's) + the manager's key ⇒ { holds, role }
function holdsFrom(access, key) {
  if (!isObj(access) || access.ok !== true || !isObj(access.facts)) return NOT;
  const { facts, state } = access;
  if (facts.owner === true && (state === 'member' || state === 'retired')) return { holds: true, role: 'owner' };
  if (facts.manager === true && state === 'member' && key === true) return { holds: true, role: 'manager' };
  return NOT;
}

// ⇒ { ok: true, holds, role, brandId, state } | { ok: false, code } ('unavailable' = an outage; other codes = the context refusal)
async function payoutsReadAt({ db }, ctx, rid) {
  const a = await resolveAccess({ db }, ctx, rid);
  if (!a || a.ok !== true) return { ok: false, code: (a && a.code) || 'unavailable' };
  let key = false;
  if (a.facts.manager === true && a.facts.owner !== true && a.state === 'member') {
    try { key = (await db.ref(`brand_members/${a.brandId}/manager_perms/${a.uid}/can_read_payouts`).once('value')).val() === true; }
    catch (_) { return { ok: false, code: 'unavailable' }; }
  }
  return { ok: true, ...holdsFrom(a, key), brandId: a.brandId, state: a.state };
}

module.exports = { holdsFrom, payoutsReadAt };
