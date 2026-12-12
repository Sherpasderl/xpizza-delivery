// portal-format.js — money() and orderNo(), plus the drift guard on the synced order-number rule (rule 4: one source).
// Run: node --test xpizza-portal/portal-format.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { money, orderNo } from './portal-format.js';

const NB = ' ';
const here = path.dirname(fileURLToPath(import.meta.url));

test('money: «L 420.00», «L 1 235.50», «L 2 980.00» (MK-7 v4 L()); never a negative or a fraction of a cent', () => {
  assert.equal(money(42000), `L${NB}420.00`);
  assert.equal(money(123550), `L${NB}1${NB}235.50`);
  assert.equal(money(298000), `L${NB}2${NB}980.00`);
  assert.equal(money(123456789), `L${NB}1${NB}234${NB}567.89`);
  assert.equal(money(0), `L${NB}0.00`);
  assert.equal(money(5), `L${NB}0.05`);
  for (const bad of [-5, 1.5, '420', null, undefined, NaN]) assert.equal(money(bad), null, String(bad));
});

test('orderNo: «#47» from a positive integer; anything else ⇒ null (the long order id is never a fallback, owner 10-12)', () => {
  assert.equal(orderNo(47), '#47');
  assert.equal(orderNo(518), '#518');
  for (const bad of [0, -3, 4.5, '47', null, undefined, 'ord_abc123']) assert.equal(orderNo(bad), null, String(bad));
});

test('🔴 drift: the portal\'s orderNumberOf line is byte-identical to customer-app/form-order-number.js (one rule, two bundles)', () => {
  const line = (src) => { const m = src.split('\n').filter((l) => l.startsWith('function orderNumberOf(')); assert.equal(m.length, 1); return m[0]; };
  const capp = fs.readFileSync(path.join(here, '..', 'customer-app', 'form-order-number.js'), 'utf8');
  const mine = fs.readFileSync(path.join(here, 'portal-format.js'), 'utf8');
  assert.equal(line(mine), line(capp));
});
