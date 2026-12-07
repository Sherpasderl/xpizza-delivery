'use strict';
// PLAN-capp-S1-admission r4 §2.4.1 (#664-9) — ONE hidden line from a REAL terminal: nothing echoed, nothing written but the label and a
// newline. Refuses unless the input is a TTY (exit code 2 from the caller: «run in your own terminal»). Ctrl-C / Ctrl-D / end of input ⇒
// rejects with code 'cancelled' (the caller writes nothing). Raw mode is restored on EVERY exit: resolve, reject, a thrown handler, SIGINT.
//   hiddenPrompt(label, { input = process.stdin, output = process.stderr }) → Promise<string>
function hiddenPrompt(label, { input = process.stdin, output = process.stderr } = {}) {
  if (!input || input.isTTY !== true || typeof input.setRawMode !== 'function') {
    return Promise.reject(Object.assign(new Error('not a terminal'), { code: 'not_tty' }));
  }
  return new Promise((resolve, reject) => {
    const wasRaw = input.isRaw === true;
    let buf = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      process.removeListener('SIGINT', onSigint);
      try { input.setRawMode(wasRaw); } catch (_) { /* the terminal is gone */ }
      if (typeof input.pause === 'function') input.pause();
      try { output.write('\n'); } catch (_) { /* the output is gone */ }
      if (err) { buf = ''; reject(err); } else { const v = buf; buf = ''; resolve(v); }
    };
    const cancelled = () => Object.assign(new Error('cancelled'), { code: 'cancelled' });
    function onData(chunk) {
      try {
        for (const ch of String(chunk)) {
          if (ch === '\u0003' || ch === '\u0004') return finish(cancelled());   // Ctrl-C / Ctrl-D
          if (ch === '\r' || ch === '\n') return finish(null);
          if (ch === '\u007f' || ch === '\b') { buf = buf.slice(0, -1); continue; }
          if (ch >= ' ') buf += ch;
        }
      } catch (e) { finish(Object.assign(new Error('failed'), { code: 'failed' })); }
      return undefined;
    }
    const onEnd = () => finish(cancelled());
    const onSigint = () => finish(cancelled());
    // Codex #698 P3: the setup is INSIDE the cleanup boundary — a throw after raw mode is on still restores the terminal and every listener
    try {
      output.write(label);
      input.setRawMode(true);
      input.on('data', onData);
      input.on('end', onEnd);
      process.on('SIGINT', onSigint);
      if (typeof input.resume === 'function') input.resume();
    } catch (_) { finish(Object.assign(new Error('failed'), { code: 'failed' })); }
  });
}
module.exports = { hiddenPrompt };
