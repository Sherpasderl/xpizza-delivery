'use strict';
// TEST-ONLY (PLAN-capp-S1-admission r4 cells 13 / 13b / 13c / 13d): launches tools/sdk-config-set.js AS MAIN (Module.runMain, so its own
// launch guard and global handlers run exactly as `node tools/sdk-config-set.js` would), with:
//   · a scripted TTY on process.stdin (S1_RUNNER_KEYS: a JSON list, one entry typed per prompt then Enter; '\u0003' = Ctrl-C);
//   · the network substituted BELOW the real google-auth-library / gaxios stack:
//       S1_RUNNER_NET=adapter:<ok|403|net>  gaxios's own transport (Gaxios.prototype._defaultAdapter) answers — token + addVersion;
//       S1_RUNNER_NET=tls:<port>            node's tls.connect hands back a plain socket to a local server (the real node-fetch + https
//                                           path above it, incl. NODE_DEBUG's https logging);
//   · spies recorded to S1_RUNNER_REPORT (a path OUTSIDE every scanned tree): the modules loaded, child_process use, unhandled rejections.
// No S1_RUNNER_* value ever holds a secret the scan looks for, except KEYS, which is env — never scanned.
const Module = require('module');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const report = { loaded: [], spawned: [], unhandled: 0, rawCalls: [] };
const save = () => { try { fs.writeFileSync(process.env.S1_RUNNER_REPORT, JSON.stringify(report)); } catch (_) { /* best-effort */ } };
process.on('exit', save);
const realLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (/google-auth-library|hidden-prompt|gaxios/.test(request)) report.loaded.push(request);
  return realLoad.call(this, request, ...rest);
};
const cp = require('child_process');
for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  cp[k] = (...a) => { report.spawned.push(k); save(); throw new Error('child_process refused in this test'); };
}
process.on('unhandledRejection', () => { report.unhandled += 1; });

// the scripted terminal
const keys = JSON.parse(process.env.S1_RUNNER_KEYS || '[]');
const tty = new EventEmitter();
Object.assign(tty, {
  isTTY: true, isRaw: false, fd: 0,
  setRawMode(v) { report.rawCalls.push(v); tty.isRaw = v; return tty; },
  resume() { const k = keys.shift(); if (k !== undefined) setImmediate(() => tty.emit('data', k === '\u0003' ? k : `${k}\r`)); else if (process.env.S1_RUNNER_EOF === '1') setImmediate(() => tty.emit('end')); return tty; },
  pause() { return tty; },
  setEncoding() { return tty; },
});
Object.defineProperty(process, 'stdin', { value: tty, configurable: true });

const net = process.env.S1_RUNNER_NET || 'none';
if (net.startsWith('adapter:')) {
  const kind = net.slice('adapter:'.length);
  const { Gaxios } = require('gaxios');
  Gaxios.prototype._defaultAdapter = async function adapter(opts) {
    const url = String(opts.url);
    if (/oauth2\.googleapis\.com\/token/.test(url)) return { config: opts, status: 200, statusText: 'OK', headers: {}, data: { access_token: process.env.S1_RUNNER_ATOKEN || 'at', expires_in: 3600, token_type: 'Bearer' }, request: { responseURL: url } };
    if (kind === 'net') throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (kind === '403') return { config: opts, status: 403, statusText: 'Forbidden', headers: {}, data: { error: { code: 403, status: 'PERMISSION_DENIED' } }, request: { responseURL: url } };
    return { config: opts, status: 200, statusText: 'OK', headers: {}, data: { name: 'projects/123456/secrets/SDK_PP_CONFIG/versions/7', state: 'ENABLED' }, request: { responseURL: url } };
  };
} else if (net.startsWith('tls:')) {
  const port = Number(net.slice('tls:'.length));
  const tls = require('tls'); const plain = require('net');
  tls.connect = (...a) => { const s = plain.connect(port, '127.0.0.1'); const cb = a.find((x) => typeof x === 'function'); if (cb) s.once('connect', cb); s.once('connect', () => s.emit('secureConnect')); return s; };
}

const tool = path.join(__dirname, '..', '..', 'tools', 'sdk-config-set.js');
process.argv[1] = tool;
Module.runMain();
