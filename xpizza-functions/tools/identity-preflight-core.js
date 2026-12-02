'use strict';
// B7 r1 §6 — the READ-ONLY release preflight for the identity ownership change (rules: no client writes the identity; one phone rule
// on drafts). PURE: the CLI (tools/identity-preflight.js) hands it what it read.
// Output = restaurant ids, FIELD NAMES, pass / fail categories and counts only — never a stored value (no phone, no coordinates).
// Any finding ⇒ ok:false ⇒ the CLI exits non-zero and the rules release halts.
//   per identity: the required children are present; no key outside the ownership table; display_mark is set; the phone passes the
//                 one branch-phone rule;
//   per draft:    the phone passes the same rule (the draft path now uses it);
//   per hub the dispatch clients carry as a literal: the LIVE stored hub equals it (what the dispatch read parity rests on);
//   the write switch (platform_config/membership_writes_enabled) is printed as ONE informational on/off line: it is NOT a finding
//   (advisor 2026-11-30: the prep endpoint stays live without it; the switch belongs to the membership acceptance checkpoint).
const { OWNERSHIP } = require('../branches/identity-ownership');
const { HN_MOBILE } = require('../branches/branch-ops');

const REQUIRED = Object.freeze(['name', 'hub_lat', 'hub_lng', 'phone', 'whatsapp_instance', 'whatsapp_enabled', 'delivery_radius_km', 'hours', 'active', 'version']);   // the rules' own hasChildren list
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NUM = '(-?\\d+(?:\\.\\d+)?)';

// the hub literals a dispatch client source carries: every `ALLOWED_HUBS = { <rid>: { lat, lng }, … }` (a member may point at the
// file's RESTAURANT literal). → [{ rid, lat, lng }] ; a block that cannot be read is reported, never skipped.
function hubLiteralsOf(source) {
  const src = String(source || '');
  const out = []; const unread = [];
  const base = new RegExp(`RESTAURANT\\s*=\\s*\\{\\s*lat:\\s*${NUM},\\s*lng:\\s*${NUM}`).exec(src);
  const blocks = [...src.matchAll(/ALLOWED_HUBS\s*=\s*\{([^;]*)\};/g)];
  for (const b of blocks) {
    const members = [...b[1].matchAll(/([A-Za-z0-9_]+):\s*\{\s*lat:\s*([^,]+),\s*lng:\s*([^}]+)\}/g)];
    if (!members.length) { unread.push('ALLOWED_HUBS'); continue; }
    for (const m of members) {
      const num = (t, k) => { const s = t.trim(); if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s); if (s === `RESTAURANT.${k}` && base) return Number(base[k === 'lat' ? 1 : 2]); return NaN; };
      const [lat, lng] = [num(m[2], 'lat'), num(m[3], 'lng')];
      if (Number.isFinite(lat) && Number.isFinite(lng)) out.push({ rid: m[1], lat, lng }); else unread.push(m[1]);
    }
  }
  return { hubs: out, unread, blocks: blocks.length };
}

// → { ok, findings: [{ code, rid?, fields?, source? }], counts }
function preflight({ restaurants, writesEnabled, dispatchSources }) {
  const findings = [];
  const rs = isObj(restaurants) ? restaurants : {};
  let identities = 0; let drafts = 0;
  for (const rid of Object.keys(rs).sort()) {
    const node = isObj(rs[rid]) ? rs[rid] : {};
    if (node.identity != null) {
      identities += 1;
      const id = node.identity;
      if (!isObj(id)) { findings.push({ code: 'identity_malformed', rid }); continue; }
      const missing = REQUIRED.filter((k) => id[k] === undefined || id[k] === null);
      if (missing.length) findings.push({ code: 'required_missing', rid, fields: missing });
      const unknown = Object.keys(id).filter((k) => !Object.prototype.hasOwnProperty.call(OWNERSHIP, k)).sort();
      if (unknown.length) findings.push({ code: 'unknown_key', rid, fields: unknown });
      if (!(typeof id.display_mark === 'string' && id.display_mark.length >= 1 && id.display_mark.length <= 2)) findings.push({ code: 'display_mark_unset', rid });
      if (!(typeof id.phone === 'string' && HN_MOBILE.test(id.phone))) findings.push({ code: 'identity_phone_not_mobile', rid });
    }
    if (node.draft != null) {
      drafts += 1;
      const d = node.draft;
      if (!(isObj(d) && typeof d.phone === 'string' && HN_MOBILE.test(d.phone))) findings.push({ code: 'draft_phone_not_mobile', rid });
    }
  }
  let literals = 0;
  const sources = isObj(dispatchSources) ? dispatchSources : {};
  if (!Object.keys(sources).length) findings.push({ code: 'dispatch_source_missing' });
  for (const name of Object.keys(sources).sort()) {
    const { hubs, unread, blocks } = hubLiteralsOf(sources[name]);
    if (!blocks) findings.push({ code: 'dispatch_literals_not_found', source: name });
    for (const u of unread) findings.push({ code: 'dispatch_literal_unreadable', source: name, rid: u });
    for (const h of hubs) {
      literals += 1;
      const id = isObj(rs[h.rid]) && isObj(rs[h.rid].identity) ? rs[h.rid].identity : null;
      if (!id) findings.push({ code: 'hub_identity_missing', source: name, rid: h.rid });
      else if (!(id.hub_lat === h.lat && id.hub_lng === h.lng)) findings.push({ code: 'hub_differs', source: name, rid: h.rid, fields: ['hub_lat', 'hub_lng'] });
    }
  }
  const by = {};
  for (const f of findings) by[f.code] = (by[f.code] || 0) + 1;
  return { ok: findings.length === 0, findings, info: { writes_switch_on: writesEnabled === true }, counts: { identities, drafts, hub_literals: literals, findings: findings.length, by_code: by } };
}

// names / codes / counts only
function linesOf(result) {
  const out = [`identities ${result.counts.identities} · drafts ${result.counts.drafts} · dispatch hub literals ${result.counts.hub_literals} · findings ${result.counts.findings}`];
  for (const f of result.findings) out.push(`  FAIL ${f.code}${f.rid ? ` rid=${f.rid}` : ''}${f.source ? ` source=${f.source}` : ''}${f.fields ? ` fields=${f.fields.join(',')}` : ''}`);
  out.push(`  INFO membership writes switch: ${result.info.writes_switch_on ? 'on' : 'off'} (not required for this release)`);
  out.push(result.ok ? 'PASS — the identity rules release may proceed' : 'HALT — resolve every finding before the rules release');
  return out;
}

module.exports = { preflight, hubLiteralsOf, linesOf, REQUIRED };
