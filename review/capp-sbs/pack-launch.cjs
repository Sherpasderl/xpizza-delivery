'use strict';
// SBS ONLY (`--set launch`): the web bundle of the launch-stack tip WITH the `accountDelete` flag (+ sdkPay for V-9's in-app pickup
// placement). The tree's ACCOUNT_DELETE_GATE stays null (C-1 merges dark), so the packager's own test seam injects a gate whose «core»
// and «drain» are files that ARE in the commit — this run proves the SCREENS, never the release gate (the packager's refusal is
// package-capp.test C1-19's). sdkPay has no gate (package-capp.js FLAGS). Writes exactly build()'s files.
// Usage: node pack-launch.cjs <repo> <sha> <out> <flags>   (flags e.g. guestCardOnly,signup,intlPhone,sdkPay,accountDelete)
const fs = require('fs'), path = require('path');
const [repo, sha, out, flags] = process.argv.slice(2);
if (!repo || !sha || !out || !flags) throw new Error('usage: node pack-launch.cjs <repo> <sha> <out> <flags>');
const P = require(path.join(repo, 'platform/native/package-capp.js'));
const B = P.build({ sha, root: repo, target: 'web', env: 'production', flags: flags.split(',').filter(Boolean),
  accountDeleteGate: { core: 'xpizza-functions/signup-endpoints.js', drain: 'xpizza-functions/payments/sdk/cards.js', deploy_proof: 'DEC 0', gl_proof: 'DEC 0' } });
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`);
for (const [rel, buf] of B.files) { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
console.log(`pack-launch: web build ${B.manifest.build} flags [${B.manifest.flags}] → ${out} (${B.files.size} files)`);
