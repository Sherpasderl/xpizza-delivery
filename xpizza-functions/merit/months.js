'use strict';
// MERIT — the month helpers on ISO days (pure, no I/O). Moved verbatim out of merit/nightly.js (which re-exports them) so the merit READ
// (merit/level-read.js, imported by the Anuncio's live free-week entitlement) does not pull the nightly's whole closure (stats, schedule)
// into every function that reads a level (PLAN-merit-rewards-r4 §5, rule 7).
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const nextMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`; };
const prevMonthStart = (iso) => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`; };

module.exports = { monthStart, nextMonthStart, prevMonthStart };
