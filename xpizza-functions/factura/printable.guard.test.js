'use strict';
// PRINTABLE-PIN (Codex #623 P2) — factura/printable.js claims which characters the thermal factura printer can reproduce.
// That claim is only trustworthy if it NEVER diverges from the real encoder. This guard imports the FROZEN encoder
// xpizza-factura/src/escpos.js and, for a sweep of code points, compares printable.encodesChar() against the bytes escpos
// actually emits for a one-character line. It goes red the instant the predicate and the encoder disagree — so the
// "single source" is verified against escpos, never a copied list. Run: node factura/printable.guard.test.js
const assert = require('assert');
const { encodeFactura, CMD } = require('../../xpizza-factura/src/escpos');   // the REAL encoder (read-only; never edited here)
const { encodesChar } = require('./printable');

const FRONT = CMD.INIT.length + CMD.CODEPAGE.length;     // ESC @ (reset) + ESC t 19 (PC858) prepended to every buffer
const TAIL = 1 + CMD.FEED.length + CMD.CUT.length;       // per-line LF + FEED + CUT appended after the one line
// the bytes escpos emits FOR the character itself (one plain, unstyled line holding only that character)
function encoderBytes(ch) { const buf = encodeFactura({}, [ch], { logo: false }); return buf.slice(FRONT, buf.length - TAIL); }
// escpos reproduces `ch` faithfully iff it emitted exactly one byte equal to the code point, and that byte is printable
function encoderFaithful(ch) { const b = encoderBytes(ch); return b.length === 1 && b[0] === ch.codePointAt(0) && b[0] >= 0x20 && b[0] !== 0x7f; }

const mismatches = [];
let swept = 0;
const sweep = [];
for (let cp = 0x00; cp <= 0x24ff; cp++) sweep.push(cp);
for (const cp of [0x201c, 0x201d, 0x2028, 0x2029, 0x1f355]) sweep.push(cp);   // curly quotes, line/paragraph separators, an emoji
for (const cp of sweep) { const ch = String.fromCodePoint(cp); if (encodesChar(ch) !== encoderFaithful(ch)) mismatches.push('U+' + cp.toString(16).toUpperCase().padStart(4, '0')); swept++; }
assert.strictEqual(mismatches.length, 0, `🔴 PRINTABLE-PIN: the predicate disagrees with the REAL escpos encoder at ${mismatches.slice(0, 20).join(', ')}${mismatches.length > 20 ? ' …' : ''}`);

// anchors (so the pin is not vacuously green): the known hazards MUST be refused, the accents MUST pass
for (const cp of [0x201c, 0x201d, 0x2028, 0x2029, 0x010a, 0x0009, 0x0000, 0x007f, 0x1f355]) assert.strictEqual(encodesChar(String.fromCodePoint(cp)), false, `🔴 PRINTABLE-PIN: U+${cp.toString(16)} must be refused`);
for (const cp of [0xe1, 0xe9, 0xed, 0xf3, 0xfa, 0xf1, 0xfc]) assert.strictEqual(encodesChar(String.fromCodePoint(cp)), true, `🔴 PRINTABLE-PIN: accent U+${cp.toString(16)} must print`);

console.log(`printable-pin: OK (${swept} code points pinned to the real escpos encoder; hazards + accents anchored)`);
