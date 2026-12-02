'use strict';
// #436 P2-8 — r4.2 §2.6 inbound PIN redaction (adapted to r4: PINs are issued before enforcement, so «dark» = nothing to redact):
//   RED-NOTOKEN   a body with no 4-digit token passes UNCHANGED with ZERO reads (the inactive-feature behaviour: «Casa 12; ya voy saliendo»)
//   RED-MATCH     a token equal to an ACTIVE PIN (also spaced / dotted / dashed) ⇒ «[código]»; other 4-digit tokens stay
//   RED-NOMATCH   live index, no match ⇒ unchanged («Casa 1234; teléfono termina en 5678»)
//   RED-FAIL      the index read fails ⇒ EVERY 4-digit token is redacted before any sink
//   RED-EVENT     redactEventData returns a COPY with only body changed (the caller's object untouched; no body ⇒ same object)
// Run: node inbound-redact.test.js
const assert = require('assert');
const { makeHonestDb } = require('./_honest-rtdb-model');
const R = require('./inbound-redact');
let n = 0; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
(async () => {
  await cell('RED-NOTOKEN: no 4-digit token ⇒ unchanged, zero reads', async (L) => {
    const reads = []; const db = makeHonestDb({ delivery_pins: { o1: { pin: '4821' } } }, { beforeRead: async (p) => { reads.push(p); } });
    assert.deepStrictEqual([await R.redactBody(db, 'Casa 12; ya voy saliendo'), reads], ['Casa 12; ya voy saliendo', []], `🔴 ${L}`);
  });
  await cell('RED-MATCH: an active PIN (plain / spaced / dotted / dashed) ⇒ «[código]»; other tokens stay', async (L) => {
    const db = makeHonestDb({ delivery_pins: { o1: { pin: '4821' }, o2: { pin: '0093' }, o3: { pin: '7777', final: 'delivered' } } });
    assert.strictEqual(await R.redactBody(db, 'mi código es 4821 y la casa 1234'), 'mi código es [código] y la casa 1234', `🔴 ${L}: plain`);
    assert.strictEqual(await R.redactBody(db, 'el viejo 7777'), 'el viejo 7777', `🔴 ${L}: a FINAL (purged) record is not live`);
    assert.strictEqual(await R.redactBody(db, 'es 4 8 2 1, o 0.0.9.3 o 4-8-2-1'), 'es [código], o [código] o [código]', `🔴 ${L}: separators`);
  });
  await cell('RED-NOMATCH: live index, no match ⇒ unchanged', async (L) => {
    const db = makeHonestDb({ delivery_pins: { o1: { pin: '4821' } } });
    assert.strictEqual(await R.redactBody(db, 'Casa 1234; teléfono termina en 5678'), 'Casa 1234; teléfono termina en 5678', `🔴 ${L}`);
  });
  await cell('RED-FAIL: the index read fails ⇒ every 4-digit token redacted', async (L) => {
    const db = makeHonestDb({}, { beforeRead: async () => { throw new Error('unavailable'); } });
    assert.strictEqual(await R.redactBody(db, 'Casa 1234; código 4821'), 'Casa [código]; código [código]', `🔴 ${L}`);
  });
  await cell('RED-EVENT: a copy with only body changed; no body ⇒ the same object', async (L) => {
    const db = makeHonestDb({ delivery_pins: { o1: { pin: '4821' } } });
    const ev = { from: '504@c.us', body: 'pin 4821', type: 'chat' }; const out = await R.redactEventData(db, ev);
    assert.deepStrictEqual([out, ev.body], [{ from: '504@c.us', body: 'pin [código]', type: 'chat' }, 'pin 4821'], `🔴 ${L}`);
    const nb = { type: 'image' }; assert.strictEqual(await R.redactEventData(db, nb), nb, `🔴 ${L}: no body`);
  });
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`inbound-redact: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
