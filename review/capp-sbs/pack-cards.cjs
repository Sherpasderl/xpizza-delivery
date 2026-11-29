'use strict';
// SBS ONLY (`--set c3`): the web bundle of a tip WITH the `cards` flag. The tree's CARDS_GATE stays null (C-3 merges dark), so the packager's
// own test seam injects a gate whose «drain» is a file that IS in the commit — this run proves the screens, never the release gate (the
// packager's refusal is package-capp.test C3-19's). Writes exactly build()'s files. Usage: node pack-cards.cjs <repo> <sha> <out> <flags>
const fs = require('fs'), path = require('path');
const [repo, sha, out, flags] = process.argv.slice(2);
const P = require(path.join(repo, 'platform/native/package-capp.js'));
const B = P.build({ sha, root: repo, target: 'web', env: 'production', flags: flags.split(',').filter(Boolean), cardsGate: { drain: 'xpizza-functions/payments/sdk/cards.js', gl_proof: 'DEC 0' } });
if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`);
for (const [rel, buf] of B.files) { const f = path.join(out, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); }
console.log(`pack-cards: web build ${B.manifest.build} flags [${B.manifest.flags}] → ${out} (${B.files.size} files)`);
