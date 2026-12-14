'use strict';
// getSherpaSettings (G6 S1; portal PLAN-portal-g6-sherpa-admin r1 §2.6 + r2 §3; allowlist delta approved by the advisor 2026-12-02)
// — the MERCHANT's read-only view of what Sherpa set for one of their branches (G6-c «Ajustes de Sherpa»).
//
//   POST { rid } → 200 { rewards, whatsapp_copy }
//     rewards        { on: false } | { on: true, kind: 'punch' | 'points', goal, welcome, reward }
//     whatsapp_copy  { items_emoji, ready_line, ack_emoji } | null   (null = nothing is configured for this branch yet)
//   FACTS only: the portal composes the sentences. It serializes EXACTLY this allowlist — never the earn rate, the redemption rate,
//   the exclusions, a version, the ready-time model parameters, the PIN / enforcement settings, or anything of another brand.
//
// AUTH: a verified ID token (customer / handheld refused before any read), then the membership authority for THAT rid: the brand's
// owner or a manager of that branch, on a member or staged branch. Anything else (another brand's rid, kitchen staff, a dispatcher,
// a retired or unknown branch) ⇒ 403. An authorization or config outage ⇒ 503, never a guessed answer.
// SOURCE: the branch's validated platform-config PROJECTION (what is live for its customers), read fresh — no last-known-good here.
// Today the rewards section is the branch's own; B6 re-points it to the brand's rewards authority.
const { verifiedContext, accessFor } = require('./ops-core');
const { createPlatformConfigReader } = require('../platform-config/reader');

const reply = (status, body) => ({ status, body });
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function rewardsView(r) {
  if (r === null) return { on: false };
  return { on: true, kind: r.earn.kind, goal: r.goal, welcome: r.welcome, reward: r.redemption.reward };
}

async function getSherpaSettingsCore({ db, verifyIdToken }, req) {
  if (!req || req.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const v = await verifiedContext({ verifyIdToken }, req);
  if (v.fail) return v.fail;
  const body = req.body;
  if (!isObj(body) || Object.keys(body).length !== 1 || typeof body.rid !== 'string' || !body.rid) return reply(400, { error: 'bad_request', field: 'rid' });
  const a = await accessFor(db, v.ctx, body.rid);
  if (a.fail) return a.fail;
  const { facts, state } = a.access;
  if (!(facts.owner || facts.manager) || !(state === 'member' || state === 'staged')) return reply(403, { error: 'not_authorized' });
  const cfg = await createPlatformConfigReader().read(db, body.rid);   // a new reader per call: no last-known-good, a fresh read or nothing
  if (!cfg.ok) return cfg.reason === 'absent' ? reply(200, { rewards: { on: false }, whatsapp_copy: null }) : reply(503, { error: 'unavailable', retryable: true });
  const w = cfg.fields.whatsapp_copy;
  return reply(200, { rewards: rewardsView(cfg.fields.rewards), whatsapp_copy: { items_emoji: w.items_emoji, ready_line: w.ready_line, ack_emoji: w.ack_emoji } });
}

module.exports = { getSherpaSettingsCore, rewardsView };
