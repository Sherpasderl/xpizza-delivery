'use strict';

/**
 * Seed /restaurants/{rid}/identity (config-plane identity) for x_pizza and la_musa.
 * Phase 0 Step 2. Run ONCE per environment, deliberately, AFTER the emulator suite is green.
 *
 * SAFETY:
 *  - Idempotent: skips any rid whose /restaurants/{rid}/identity already exists (never clobbers).
 *  - Never reads or writes /restaurants/{rid}/factura_config (owned by the factura system).
 *  - Self-validates each payload shape BEFORE writing — Admin SDK bypasses RTDB .validate, so the
 *    rules' type/shape guarantees must be re-asserted here.
 *  - la_musa ships DARK: active:false + whatsapp_enabled:false (no traffic until full validation).
 *
 * Config via .env: FB_DATABASE_URL, GOOGLE_APPLICATION_CREDENTIALS (or SERVICE_ACCOUNT_JSON),
 * ULTRAMSG_INSTANCE_ID (x_pizza's connected WhatsApp instance id, e.g. "instance170156").
 */

require('dotenv').config();
const admin = require('firebase-admin');

const XPIZZA_INSTANCE = process.env.ULTRAMSG_INSTANCE_ID;

const IDENTITIES = {
  x_pizza: {
    name: 'X Pizza', // seeded as-is to preserve current behavior (brand 'X. Pizza' tracked separately)
    hub_lat: 15.507489753573818,
    hub_lng: -88.0398486953722,
    phone: '+50497952893',
    whatsapp_instance: XPIZZA_INSTANCE, // from .env (not committed)
    whatsapp_enabled: true,
    delivery_radius_km: 7,
    hours: {
      sun: { open: true, start: '12:00', end: '19:45' },
      mon: { open: true, start: '12:00', end: '19:45' },
      tue: { open: true, start: '12:00', end: '19:45' },
      wed: { open: true, start: '12:00', end: '19:45' },
      thu: { open: true, start: '12:00', end: '20:45' },
      fri: { open: true, start: '12:00', end: '20:45' },
      sat: { open: true, start: '12:00', end: '20:45' },
    },
    active: true,
    version: 1,
  },
  la_musa: {
    name: 'La Musa',
    hub_lat: 15.50414,
    hub_lng: -88.03848,
    phone: '+50493736607',
    whatsapp_instance: '', // instance not provisioned yet (plan step 22)
    whatsapp_enabled: false, // dark
    delivery_radius_km: 9.66,
    hours: {
      mon: { open: false },
      tue: { open: true, start: '17:00', end: '20:45' },
      wed: { open: true, start: '17:00', end: '20:45' },
      thu: { open: true, start: '17:00', end: '20:45' },
      fri: { open: true, start: '17:00', end: '21:45' },
      sat: { open: true, start: '17:00', end: '21:45' },
      sun: { open: true, start: '12:00', end: '19:45' },
    },
    active: false, // dark — no traffic until full integration validation
    version: 1,
  },
};

// S4 C′ (PLAN-capp-S4 r5 §0 + r5.1 BC-3): the seed validates hours through the ONE grammar — a DELIBERATE policy change
// (stricter: start < end, no unknown/extra keys, a closed day carries no times). Existing identities are unaffected (the seed
// never clobbers); a legacy-style seed value now REFUSES instead of writing.
const { hours7Errors } = require('./schedule/hours-grammar');

/** Re-assert the shape the RTDB .validate rules enforce (Admin SDK bypasses them). Throws on any violation. */
function assertIdentityShape(rid, id) {
  const req = ['name', 'hub_lat', 'hub_lng', 'phone', 'whatsapp_instance', 'whatsapp_enabled',
    'delivery_radius_km', 'hours', 'active', 'version'];
  for (const k of req) {
    if (!Object.prototype.hasOwnProperty.call(id, k)) throw new Error(`${rid}: missing identity field '${k}'`);
  }
  if (typeof id.name !== 'string' || !id.name) throw new Error(`${rid}: name must be a non-empty string`);
  if (typeof id.hub_lat !== 'number' || typeof id.hub_lng !== 'number') throw new Error(`${rid}: hub_lat/hub_lng must be numbers`);
  if (typeof id.phone !== 'string') throw new Error(`${rid}: phone must be a string`);
  if (typeof id.whatsapp_instance !== 'string') throw new Error(`${rid}: whatsapp_instance must be a string`);
  if (typeof id.whatsapp_enabled !== 'boolean') throw new Error(`${rid}: whatsapp_enabled must be a boolean`);
  if (typeof id.delivery_radius_km !== 'number') throw new Error(`${rid}: delivery_radius_km must be a number`);
  if (typeof id.active !== 'boolean') throw new Error(`${rid}: active must be a boolean`);
  if (typeof id.version !== 'number') throw new Error(`${rid}: version must be a number`);
  // hours: all 7 days, each {open:false} or {open:true, start:'HH:MM', end:'HH:MM'} (no nulls)
  if (!id.hours || typeof id.hours !== 'object') throw new Error(`${rid}: hours must be an object`);
  const hoursErr = hours7Errors(id.hours);
  if (hoursErr.length) throw new Error(`${rid}: hours.${hoursErr[0]}`);
}

// the ONE write of a seeded identity (never touches factura_config) — 'written' | 'exists'. ATOMICALLY create-only (merit r4 §D, Codex
// #275 P3): one transaction writes only over null and returns any existing node unchanged, so an identity created after a check can
// never be clobbered. Decided from the LAST run: the Admin SDK's first call sees the cached value (null when cold) — never trusted.
// Legacy: it stamps NO onboarded_at (onboarded_at = the go-live day, stamped only by branch-ops goLivePatch; a legacy brand goes live at its O3 cutover).
async function seedOne(db, rid, id) {
  let created = false;
  const tx = await db.ref(`restaurants/${rid}/identity`).transaction((cur) => {
    if (cur === null) { created = true; return id; }
    created = false; return cur;
  }, undefined, false);
  return created && tx.committed ? 'written' : 'exists';
}

// THE SEED BODY (G6 S5a, Codex #921; asm21 merge): every identity goes through seedOne above — ONE create-only transaction per
// identity, never a read followed by a `set`. A seed that lands late (started before a branch existed, written after it was created,
// activated, edited) can therefore never overwrite an identity or take its `version` back to 1: the branch lifecycle
// (branches/branch-store.js) relies on identity.version never moving backwards. One implementation (seedOne), two callers.
// → { [rid]: 'written' | 'skipped' }
async function seedIdentities(db, identities, log = () => {}) {
  // Validate every payload up front — refuse to write anything if any is malformed.
  for (const [rid, id] of Object.entries(identities)) assertIdentityShape(rid, id);
  const out = {};
  for (const [rid, id] of Object.entries(identities)) {
    if ((await seedOne(db, rid, id)) === 'exists') {
      out[rid] = 'skipped';
      log(`[seed] ${rid}/identity already exists — skipping (idempotent)`);
      continue;
    }
    out[rid] = 'written';
    log(`[seed] ${rid}/identity written (active=${id.active}, whatsapp_enabled=${id.whatsapp_enabled}, version=${id.version})`);
  }
  return out;
}

async function main() {
  if (!XPIZZA_INSTANCE) throw new Error('ULTRAMSG_INSTANCE_ID not set — required for x_pizza whatsapp_instance');

  // R1 (codex R1-build P1-1): emulator variables that are not ONE coherent local run ⇒ refuse (never half-prod).
  require('./tools/emu-mixed-guard')('seed_identity');
  admin.initializeApp({
    credential: admin.credential.applicationDefault(),
    databaseURL: process.env.FB_DATABASE_URL,
  });
  const db = admin.database();

  await seedIdentities(db, IDENTITIES, console.log);

  console.log('[seed] done');
  process.exit(0);
}

module.exports = { assertIdentityShape, IDENTITIES, seedOne, seedIdentities };

if (require.main === module) {
  main().catch((e) => {
    console.error('[seed] FAILED:', e.message);
    process.exit(1);
  });
}
