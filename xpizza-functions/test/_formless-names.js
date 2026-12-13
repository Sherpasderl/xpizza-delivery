'use strict';
// B12 — TEST HELPER. A restaurant with no shipped order form is drawn by the Sherpa customer app alone, which prints
// category names; so its catalog must NAME every category (catalog/source-store.js, the form-less contract). Fixtures that
// re-home a form-seeded restaurant's menu under a made-up id therefore state the names — exactly what the portal would
// require of that restaurant before its first publication. Nothing else is changed; a category that already has a name
// keeps it. Accepts a source ({ structure }) or a structure ({ categories }); returns a deep copy.
const nameOf = (id) => `Sección ${id}`;
function withCategoryNames(v) {
  const out = JSON.parse(JSON.stringify(v));
  const st = out && Array.isArray(out.categories) ? out : out && out.structure;
  if (!st || !Array.isArray(st.categories)) throw new Error('_formless-names: no categories to name');
  for (const c of st.categories) if (c !== null && typeof c === 'object' && typeof c.name !== 'string') c.name = nameOf(c.id);
  return out;
}
module.exports = { withCategoryNames, nameOf };
