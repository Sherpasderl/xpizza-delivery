'use strict';
// PAYOUTS S7 (PLAN-payouts-s7-FINAL §2.10) — the owner's input for the payout CLIs. The deposit reference comes from STDIN (piped) or a
// NO-ECHO terminal prompt; never argv, never env. Nothing read here is ever printed. Piped stdin is read once and handed out line by line
// (the reference first, then any typed affirmation).
let piped = null;
async function pipedLines() {
  if (piped) return piped;
  let buf = '';
  for await (const chunk of process.stdin) buf += chunk;
  piped = buf.split(/\r?\n/);
  return piped;
}
function ttyLine(prompt, { echo }) {
  return new Promise((resolve) => {
    const out = process.stderr; const inp = process.stdin;
    out.write(prompt);
    inp.setRawMode(true); inp.resume(); inp.setEncoding('utf8');
    let s = '';
    const done = (v) => { inp.setRawMode(false); inp.pause(); inp.removeListener('data', on); out.write('\n'); resolve(v); };
    const on = (d) => {
      for (const ch of d) {
        if (ch === '\r' || ch === '\n') return done(s);
        if (ch === '\u0003') return done(null);                        // Ctrl-C ⇒ nothing
        if (ch === '\u007f' || ch === '\b') { if (s) { s = s.slice(0, -1); if (echo) out.write('\b \b'); } continue; }
        s += ch; if (echo) out.write(ch);
      }
    };
    inp.on('data', on);
  });
}
async function read(prompt, echo) {
  if (!process.stdin.isTTY) { const l = await pipedLines(); return l.length ? l.shift() : null; }
  return ttyLine(prompt, { echo });
}
module.exports = { readSecret: (p) => read(p, false), readLine: (p) => read(p, true) };
