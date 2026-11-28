'use strict';
// TRACKER FIXES r2.10.1 (C) — the driver name from a driver RECORD already read (the recompute's one drivers/{owner} read), with the
// IDENTICAL precedence of driver-attribution.js resolveDriverName (PLAN-3a-capp-member-reads (5): the map retired for DATA):
//   firstName (driver_accounts/<uid>/first_name, read by the caller; normalized by the ONE rule) → record.display_name (a truthy string, as-is: no trim) → record.name capitalised (first upper, rest
//   lower) → null. Proven equal over every record shape in tracking/driver-name.test.js.
const { normFirstName } = require('../driver-first-name');

function driverNameFrom(uid, record, firstName = null) {
  if (!uid) return null;
  const first = normFirstName(firstName);
  if (first) return first;
  const r = record && typeof record === 'object' ? record : {};
  const dn = r.display_name;
  if (dn && typeof dn === 'string') return dn;
  const raw = r.name;
  if (raw && typeof raw === 'string') return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
  return null;
}
module.exports = { driverNameFrom };
