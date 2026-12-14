'use strict';
// SBS ONLY (`--set arrival`): the web bundle WITH the `promiseWindow` flag. The tree's PROMISE_GATE stays null (the arrival window merges
// dark), so the packager's own test seam injects a gate whose «endpoint» is a file that IS in the commit — this run proves the SCREENS,
// never the release gate (the packager's refusal is package-capp.test ARR-G1). Writes exactly build()'s files.
// Usage: node pack-arrival.cjs <repo> <sha> <out> <flags>   (flags e.g. signup,guestCardOnly,ratings,schedulingLive,promiseWindow)
const fs = require('fs'), path = require('path');
const [repo, sha, out, flags] = process.argv.slice(2);
if (!repo || !sha || !out || !flags) throw new Error('usage: node pack-arrival.cjs <repo> <sha> <out> <flags>');
const P = require(path.join(repo, 'platform/native/package-capp.js'));
const B = P.build({ sha, root: repo, target: 'web', env: 'production', flags: flags.split(',').filter(Boolean), promiseGate: { endpoint: 'xpizza-functions/quote-token.js', deploy_proof: 'DEC 0' } });
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`);
for (const [rel, buf] of B.files) { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
console.log(`pack-arrival: web build ${B.manifest.build} flags [${B.manifest.flags}] → ${out} (${B.files.size} files)`);
