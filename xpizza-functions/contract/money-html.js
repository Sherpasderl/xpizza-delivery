/* money-html.js — the WHOLE-FILE index.html money lock (money-freeze, owner decision 2026-12-06).
 *
 * WHY WHOLE-FILE: region selection missed an edge three rounds running (Codex #676 → #678 → #683): money CSS/logic is
 * scattered across the inline <script> and <style> of index.html and is NOT confined to money-named marker regions,
 * and text glued to a marker LINE slips past both the region hash and the slice freeze (#683 P1). The owner's ruling:
 * stop selecting. Raw-byte hash the FULL inline <script type=module> and the FULL <style> content of index.html, and
 * fail closed on any structural change that could introduce unhashed executable code. A re-pin rides each driver
 * change's normal review; the later slice that extracts index.html money into pure modules cuts that cost.
 *
 * STRUCTURE GATE (fail closed): exactly ONE inline `<script type=module>` (the app); every external <script> must be
 * in ALLOWED_SCRIPT_SRC (pay-rate.js, itself pinned by the C vendored-sha); NO other executable <script> (an inline
 * classic script, or an extra external one) may appear; at least one <style>. Any violation is a problem (never a
 * silent skip), because an unhashed executable script is an unlocked money surface.
 *
 * HASH: raw bytes (from parse5 source-location offsets into the original file — no serialization, no normalization):
 *   • scriptSha  = the one module script's inner bytes;
 *   • styleSha   = every <style> block's inner bytes concatenated in document order (NUL-separated);
 *   • styleCount = how many <style> blocks (a new/removed style changes both the count and the sha).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const parse5 = require('parse5');

const INDEX = path.join(__dirname, '..', '..', 'xpizza-driver', 'index.html');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// External <script src> that are allowed (not inline, so not hashed here; pay-rate.js is pinned by money-purity VENDORED_SHA).
const ALLOWED_SCRIPT_SRC = new Set(['pay-rate.js']);
const basename = (s) => String(s).replace(/[?#].*$/, '').replace(/^.*\//, '');

// Executable = a script the browser runs as code: no `type`, or a JS mime; NOT module (handled separately) and NOT a
// data block (application/json, importmap, text/template, …).
const EXECUTABLE_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module']);
const innerBytes = (src, node) => {
  const loc = node.sourceCodeLocation;
  if (!loc || !loc.startTag || !loc.endTag) return null;   // self-closed / no body → no inner content
  return src.slice(loc.startTag.endOffset, loc.endTag.startOffset);
};

function scan() {
  const src = fs.readFileSync(INDEX, 'utf8');
  const doc = parse5.parse(src, { sourceCodeLocationInfo: true });
  const moduleScripts = []; const classicInline = []; const externalBad = []; const styles = [];
  (function walk(n) {
    if (!n) return;
    if (n.tagName === 'script') {
      const attrs = {}; (n.attrs || []).forEach((a) => { attrs[a.name] = a.value; });
      const type = (attrs.type || '').trim().toLowerCase();
      const hasSrc = typeof attrs.src === 'string';
      if (hasSrc) {
        if (EXECUTABLE_TYPES.has(type) && !ALLOWED_SCRIPT_SRC.has(basename(attrs.src))) externalBad.push(attrs.src);
      } else if (type === 'module') {
        moduleScripts.push(n);
      } else if (EXECUTABLE_TYPES.has(type)) {
        classicInline.push(n);   // an inline executable classic script — unhashed money surface, fail closed
      }
      // non-executable inline (json / importmap / template) is ignored: not runnable code
    }
    if (n.tagName === 'style') styles.push(n);
    (n.childNodes || []).forEach(walk);
  })(doc);
  return { src, moduleScripts, classicInline, externalBad, styles };
}

function buildMoneyHtmlLock() {
  const { src, moduleScripts, classicInline, externalBad, styles } = scan();
  const problems = [];
  if (moduleScripts.length !== 1) problems.push(`expected exactly one inline <script type=module> in index.html, found ${moduleScripts.length}`);
  for (const s of classicInline) problems.push('an inline executable <script> (non-module) appears in index.html — unhashed money surface; move its code into the module script or a pinned module');
  for (const bad of externalBad) problems.push(`an external <script src="${bad}"> appears that is not in the allowed set {${[...ALLOWED_SCRIPT_SRC].join(', ')}} — review it`);
  if (styles.length === 0) problems.push('no <style> block found in index.html — structure changed');

  let scriptSha = null; let styleSha = null;
  if (moduleScripts.length === 1) {
    const inner = innerBytes(src, moduleScripts[0]);
    if (inner == null) problems.push('the module script has no readable inner content (source-location gap)');
    else scriptSha = sha256(Buffer.from(inner, 'utf8'));
  }
  if (styles.length > 0) {
    const parts = [];
    let ok = true;
    for (const st of styles) { const inner = innerBytes(src, st); if (inner == null) { ok = false; break; } parts.push(inner); }
    if (!ok) problems.push('a <style> block has no readable inner content (source-location gap)');
    else styleSha = sha256(Buffer.from(parts.join('\u0000'), 'utf8'));   // NUL-join so block boundaries matter
  }
  return { scriptSha, styleSha, styleCount: styles.length, problems };
}

module.exports = { buildMoneyHtmlLock, ALLOWED_SCRIPT_SRC };

if (require.main === module) {
  const r = buildMoneyHtmlLock();
  console.log(JSON.stringify({
    scriptSha: r.scriptSha, styleSha: r.styleSha, styleCount: r.styleCount, problems: r.problems,
  }, null, 2));
}
