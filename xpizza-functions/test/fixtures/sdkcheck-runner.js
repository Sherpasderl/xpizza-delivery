'use strict';
// TEST-ONLY (Codex #779 P3) — launches tools/sdk-config-check.js AS MAIN (Module.runMain, so its own launch guard and global handlers
// run exactly as `node tools/sdk-config-check.js` would) in a child process, so the test sees EVERYTHING the process prints (stdout,
// stderr, console, any dependency logging). The network is substituted BELOW the real google-auth-library / gaxios stack:
//   SCC_NET=ok|404|403|net|bad|hang   gaxios's own transport answers (token + versions/latest:access); ok serves SCC_PAYLOAD (a file
//                                     holding { data, dataCrc32c }); bad = an answer without a payload; hang = never answers
//   SCC_CRASH=1                       an uncaught throw (its message a sentinel) while the read hangs ⇒ the tool's internal path
//   SCC_ARGS                          the tool's argv (JSON); SCC_REPORT: where the spies are recorded (requests, child_process use)
const Module = require('module');
const fs = require('fs');
const path = require('path');

const report = { calls: [], spawned: [] };
const save = () => { try { fs.writeFileSync(process.env.SCC_REPORT, JSON.stringify(report)); } catch (_) { /* best-effort */ } };
process.on('exit', save);
const cp = require('child_process');
for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  cp[k] = () => { report.spawned.push(k); save(); throw new Error('child_process refused in this test'); };
}

const net = process.env.SCC_NET || 'none';
const { Gaxios } = require('gaxios');
Gaxios.prototype._defaultAdapter = async function adapter(opts) {
  const url = String(opts.url); const method = String(opts.method || 'GET').toUpperCase();
  const ans = (status, data) => ({ config: opts, status, statusText: status < 400 ? 'OK' : 'Error', headers: {}, data, request: { responseURL: url } });
  if (/oauth2\.googleapis\.com\/token/.test(url)) return ans(200, { access_token: process.env.SCC_ATOKEN || 'at', expires_in: 3600, token_type: 'Bearer' });
  report.calls.push({ url, method });
  if (net === 'hang') return new Promise(() => {});
  if (net === 'net') throw Object.assign(new Error(`socket hang up ${process.env.SCC_SENTINEL || ''}`), { code: 'ECONNRESET' });
  if (net === '404') return ans(404, { error: { code: 404, status: 'NOT_FOUND', message: `${process.env.SCC_SENTINEL || ''}` } });
  if (net === '403') return ans(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: `${process.env.SCC_SENTINEL || ''}` } });
  if (net === 'bad') return ans(200, { name: 'projects/1/secrets/SDK_PP_CONFIG/versions/9' });
  return ans(200, { name: 'projects/1/secrets/SDK_PP_CONFIG/versions/9', payload: JSON.parse(fs.readFileSync(process.env.SCC_PAYLOAD, 'utf8')) });
};
if (process.env.SCC_CRASH === '1') setTimeout(() => { throw new Error(`crash ${process.env.SCC_SENTINEL || ''}`); }, 200);

const tool = path.join(__dirname, '..', '..', 'tools', 'sdk-config-check.js');
process.argv = [process.argv[0], tool, ...JSON.parse(process.env.SCC_ARGS || '[]')];
Module.runMain();
