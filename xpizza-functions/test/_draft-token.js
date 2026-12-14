'use strict';
// Test helper (G6 S2 D-5): the draft token a materialize call must carry — read from the draft exactly as the CLI and the admin
// screen read it (branches/branch-ops.js draftToken). A rid with no draft (an already materialized branch, an unknown rid) gives a
// well-formed token that matches nothing, so those calls reach the writer's own answer.
const P = require('../branches/branch-ops');
async function draftTokenOf(db, rid) {
  const d = (await db.ref(`restaurants/${rid}/draft`).once('value')).val();
  return d !== null && typeof d === 'object' ? P.draftToken(d) : 'd.none.0.0';
}
module.exports = { draftTokenOf };
