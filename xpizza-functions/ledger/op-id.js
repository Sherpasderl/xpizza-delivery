'use strict';
// LEDGER — the canonical op id, ONE source (moved verbatim out of ledger/projector.js, which re-exports it; Codex #821): only the built-in
// crypto, so the isolated marketing group's retention reader can name an op without loading the ledger graph (portal/p2a-split.test.js).
const crypto = require('crypto');

const idOf = (family, key) => crypto.createHash('sha256').update(`${family}\u0000${key}`).digest('hex').slice(0, 32);

module.exports = { idOf };
