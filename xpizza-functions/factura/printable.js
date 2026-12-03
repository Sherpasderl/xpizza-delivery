'use strict';

/**
 * Which characters the thermal factura printer can print faithfully — the SINGLE SOURCE a manual-factura caller validates
 * free text against before reserving a número (PLAN-manual-factura r3, OD-MF3 / Codex #623 P2).
 *
 * The encoder xpizza-factura/src/escpos.js (FROZEN — never edited by this slice) emits each printed line as
 * `Buffer.from(line, 'latin1')` under code page PC858. So a character prints faithfully iff that latin1 byte equals its
 * code point and is a printable glyph (0x20..0xFF, never 0x7F):
 *   - code points > 0xFF TRUNCATE to cp & 0xFF — curly quotes U+201C/U+201D become control bytes 0x1C/0x1D, and
 *     Ċ (U+010A) becomes 0x0A, an embedded newline that breaks the layout;
 *   - bytes 0x00..0x1F and 0x7F are control codes that corrupt the 48-column grid.
 *
 * This predicate IS that rule, mirrored from the encoder's own mechanism (no copied character list). It proves the BYTE
 * equals the code point; the printer then renders those bytes under PC858, so accents (á é í ó ú ñ ü, all ≤ 0xFF) print
 * exactly as they already do on app facturas — neither better nor worse. factura/printable.guard.test.js PINS this
 * predicate against the REAL escpos output for a code-point sweep, so it goes red if the two ever disagree.
 */

function encodesChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp > 0xff) return false;              // latin1 cannot hold it; the emitted byte would be cp & 0xFF, a different glyph
  const b = Buffer.from(ch, 'latin1')[0];   // the exact byte escpos.encodeFactura would emit for this character
  return b === cp && b >= 0x20 && b !== 0x7f; // a printable PC858 glyph, never a control byte
}

// The distinct characters of `str` the printer cannot reproduce, in first-seen order (empty = all printable).
function unsupportedChars(str) {
  const bad = [];
  for (const ch of String(str)) if (!encodesChar(ch) && !bad.includes(ch)) bad.push(ch);
  return bad;
}

module.exports = { encodesChar, unsupportedChars };
