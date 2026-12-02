/* Writes a CCFD1-only copy of the local detail file, for a login-protected copy of gis-map/ that the
   district can open. The original data/cad-gis-detail.json is read only and never changed.

   In:   data/cad-gis-detail.json          (local, git-ignored; pipeline/build_gis_detail.py)
   Out:  data/cad-gis-detail.ccfd1.json    (local, git-ignored by the data/* rule; same schema)

   Kept:    incidents with any CCFD1 (CAD agency DIST) unit or agency row, the same rule as the dashboard's
            604 CCFD1 incidents; on those incidents, fire/EMS rows only (record_type "unit" or "agency_summary"),
            including mutual-aid departments that responded to the CCFD1 call.
   Dropped: every other agency's incident; law-enforcement and towing rows; the CAD incident number (replaced
            by a sequence number "C1", "C2", ..., which only links units to their incident).
   Checks before writing: the CCFD1 incident count equals facts.json cad.incidents, and every kept unit row
   links to a kept incident. Prints counts only.

   Run:  node pipeline/trim_gis_detail_ccfd1.js            (writes the file)
         node pipeline/trim_gis_detail_ccfd1.js --check    (reports, writes nothing)
*/
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.dirname(__dirname);
const IN = path.join(ROOT, "data", "cad-gis-detail.json");
const OUT = path.join(ROOT, "data", "cad-gis-detail.ccfd1.json");
const FACTS = path.join(ROOT, "data", "facts.json");
const HOME = "DIST", FIRE_EMS = new Set(["unit", "agency_summary"]);
const check = process.argv.includes("--check");
const fail = msg => { console.error(msg + " Not writing."); process.exit(1); };

if (!fs.existsSync(IN)) { console.error(`Missing ${IN}. Run python pipeline/build_gis_detail.py first.`); process.exit(1); }
const d = JSON.parse(fs.readFileSync(IN, "utf8"));
const I = Object.fromEntries(d.incidents.columns.map((c, i) => [c, i]));
const U = Object.fromEntries(d.units.columns.map((c, i) => [c, i]));

/* 1. CCFD1 incidents: any row (of any record type) with the CCFD1 agency */
const home = new Set(d.units.rows.filter(r => r[U.org] === HOME).map(r => r[U.incident_id]));
const incidents = d.incidents.rows.filter(r => home.has(r[I.id]));

/* 2. new sequence ids, so the CAD incident number is not carried over */
const newId = new Map(incidents.map((r, k) => [r[I.id], "C" + (k + 1)]));
const outIncidents = incidents.map(r => { const x = r.slice(); x[I.id] = newId.get(r[I.id]); return x; });

/* 3. fire/EMS rows on those incidents */
const units = d.units.rows.filter(r => newId.has(r[U.incident_id]) && FIRE_EMS.has(r[U.record_type]));
const outUnits = units.map(r => { const x = r.slice(); x[U.incident_id] = newId.get(r[U.incident_id]); return x; });

const dropped = d.units.rows.filter(r => newId.has(r[U.incident_id]) && !FIRE_EMS.has(r[U.record_type])).length;
const orgs = new Set(units.map(r => r[U.org]));
console.log(`Incidents: ${d.incidents.rows.length} in source -> ${outIncidents.length} CCFD1 kept`);
console.log(`Unit rows: ${d.units.rows.length} in source -> ${outUnits.length} fire/EMS rows kept (${dropped} law-enforcement/towing rows on CCFD1 calls dropped)`);
console.log(`Fire/EMS agencies on CCFD1 calls: ${orgs.size} | located incidents: ${outIncidents.filter(r => r[I.lat] != null && r[I.lng] != null).length}`);

const expected = (JSON.parse(fs.readFileSync(FACTS, "utf8")).facts.find(f => f.id === "cad.incidents") || {}).value;
if (outIncidents.length !== expected) fail(`CCFD1 incidents ${outIncidents.length} != facts.json cad.incidents ${expected}.`);
if (outUnits.some(r => !r[U.incident_id] || !r[U.incident_id].startsWith("C"))) fail("A kept unit row does not link to a kept incident.");
if (check) process.exit(0);

const out = {
  meta: Object.assign({}, d.meta, {
    scope: "CCFD1 incidents only (CAD agency DIST): fire/EMS rows only; CAD incident numbers replaced by sequence ids",
    trimmed: new Date().toISOString().slice(0, 10),
    counts: { incidents: outIncidents.length, unit_rows: outUnits.length, orphan_unit_rows: 0 },
    excluded_columns: [...(d.meta.excluded_columns || []), "CAD incident number (replaced)"],
    excluded_rows: ["other agencies' incidents", "law_enforcement", "towing"]
  }),
  incidents: { columns: d.incidents.columns, rows: outIncidents },
  units: { columns: d.units.columns, rows: outUnits }
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`Wrote ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB; source ${(fs.statSync(IN).size / 1024).toFixed(0)} KB).`);
