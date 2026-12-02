'use strict';
// V-7 (advisor 11-27, owner: phone sharing is REQUIRED to drive): startDriverShift refuses a driver without contact consent — behind the
// flag platform_config/drivers/contact_consent_required (OFF until every active driver runs the consent-capable build; rule 27).
//   V7-SHIFT-OFF      flag absent / false ⇒ the start proceeds exactly as today (no consent read)
//   V7-SHIFT-REFUSE   flag on + no consent ⇒ HttpsError failed-precondition, details { code: 'contact_consent_required' }
//   V7-SHIFT-OK       flag on + drivers/{uid}/contact_consent === true ⇒ proceeds
//   V7-SHIFT-UNREAD   the flag unreadable ⇒ today's start (never block a shift on our own read); the consent unreadable with the flag on
//                     ⇒ unavailable (retryable), never a silent start
// Run: node driver-consent.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const { assertContactConsent } = require('./driver-consent');
class HttpsError extends Error { constructor(code, msg, details) { super(msg); this.code = code; this.details = details; } }

let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
const run = async (db) => { try { await assertContactConsent(db, 'drv_a', HttpsError); return 'ok'; } catch (e) { return [e.code, e.details && e.details.code]; } };
(async () => {
  await cell('V7-SHIFT-OFF: flag absent / false ⇒ proceeds, with no consent read', async (L) => {
    const reads = []; const hook = { beforeRead: async (p) => { reads.push(p); } };
    assert.strictEqual(await run(makeHonestDb({}, hook)), 'ok', `🔴 ${L}: absent`);
    assert.strictEqual(await run(makeHonestDb({ platform_config: { drivers: { contact_consent_required: false } } }, hook)), 'ok', `🔴 ${L}: false`);
    assert.ok(!reads.some((p) => p.includes('contact_consent') && p.startsWith('drivers/')), `🔴 ${L}: no consent read (${reads})`);
  });
  await cell('V7-SHIFT-REFUSE: flag on + no consent ⇒ failed-precondition / contact_consent_required', async (L) => {
    for (const drv of [undefined, { contact_consent: false }, { contact_consent: 'yes' }]) {
      const db = makeHonestDb({ platform_config: { drivers: { contact_consent_required: true } }, ...(drv ? { drivers: { drv_a: { name: 'A', ...drv } } } : {}) });
      assert.deepStrictEqual(await run(db), ['failed-precondition', 'contact_consent_required'], `🔴 ${L}: ${JSON.stringify(drv)}`);
    }
  });
  await cell('V7-SHIFT-OK: flag on + consent true ⇒ proceeds', async (L) => {
    assert.strictEqual(await run(makeHonestDb({ platform_config: { drivers: { contact_consent_required: true } }, drivers: { drv_a: { name: 'A', contact_consent: true } } })), 'ok', `🔴 ${L}`);
  });
  await cell('V7-SHIFT-UNREAD: flag unreadable ⇒ proceeds; consent unreadable (flag on) ⇒ unavailable', async (L) => {
    assert.strictEqual(await run(makeHonestDb({}, { beforeRead: async (p) => { if (p.startsWith('platform_config')) throw new Error('down'); } })), 'ok', `🔴 ${L}: flag unreadable`);
    const r = await run(makeHonestDb({ platform_config: { drivers: { contact_consent_required: true } } }, { beforeRead: async (p) => { if (p.startsWith('drivers/')) throw new Error('down'); } }));
    assert.deepStrictEqual(r, ['unavailable', undefined], `🔴 ${L}: consent unreadable ${JSON.stringify(r)}`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`driver-consent: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
