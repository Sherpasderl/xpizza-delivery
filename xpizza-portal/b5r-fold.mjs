// B5 18c review-pricing (asm20.1, advisor 12-21): the slice's EXACT portal hunk, [now, was], cut against B5R_BASE. The NEWEST layer of all:
// portalui-guards folds it out of the raw bytes at the very lowest read (diskBytes), so RL and every older pin judge exactly what they judged
// before; its own cell pins it on disk (an edit outside or inside it fails). review-lines.js's B5 row is new text no portalui pin reads.
export const B5R_BASE = '66e8dc99b';
export const B5R_FOLD = {
 "review.js": [
  [
   "      else if (r.parts.length) v.append(el('span', 'now plain', r.parts.join(' ')));   // B5 18c: a row whose value is only its kind word draws no empty span\n",
   "      else v.append(el('span', 'now plain', r.parts.join(' ')));\n"
  ]
 ]
};
