/* Publishes calls by hour of day and by day of week to shared/cad-gis.js (`timeSummary`), so the published
   gis-map and the Graphics Agent can show them without the local detail file.

   Reads data/cad-gis-detail.json (local, git-ignored; pipeline/build_gis_detail.py) and rewrites ONLY the
   `timeSummary` line of shared/cad-gis.js.

   Published: two count tables over ALL CCFD1 incidents (CAD agency DIST, including those with no location):
     hour: {M, F, V, O, U} -> 24 counts      dow: {M, F, V, O, U} -> 7 counts (Mon..Sun)
   Counts come from shared/cad-metrics.js byHour / byDayOfWeek (same rules as the local page).
   NOT published: anything per incident. The tables are not linked to map points, not crossed with each
   other, township, area, agency or date, so a count cannot be narrowed to one call.

   Checks before writing: hourly totals equal datasets/cad_incidents_by_hour.json (already published) for every
   hour, the incident count equals shared/cad-gis.js incidentsTotal, no incident lacks an hour or a day.
   Prints counts only.

   Run:  node pipeline/build_gis_time_summary.js            (writes shared/cad-gis.js)
         node pipeline/build_gis_time_summary.js --check    (reports, writes nothing)
*/
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.dirname(__dirname);
const GIS_JS = path.join(ROOT, "shared", "cad-gis.js");
const DETAIL = path.join(ROOT, "data", "cad-gis-detail.json");
const HOURLY = path.join(ROOT, "datasets", "cad_incidents_by_hour.json");
const G = require(GIS_JS), M = require(path.join(ROOT, "shared", "cad-metrics.js"));
const check = process.argv.includes("--check");
const fail = msg => { console.error(msg + " Not writing."); process.exit(1); };

if (!fs.existsSync(DETAIL)) { console.error(`Missing ${DETAIL}. Run python pipeline/build_gis_detail.py first.`); process.exit(1); }
const ds = M.prepare(JSON.parse(fs.readFileSync(DETAIL, "utf8")));
const incs = M.filterIncidents(ds, {agency: M.HOME_AGENCY});
const h = M.byHour(ds, incs), d = M.byDayOfWeek(ds, incs);
const pick = s => Object.fromEntries(M.CATEGORY_ORDER.map(c => [c, s[c]]));
const summary = {
  scope: "All CCFD1 incidents (CAD agency DIST), including those without a location",
  period: G.cadPeriod, incidents: incs.length, days: M.DOW,
  hour: pick(h.series), dow: pick(d.series)
};

const published = JSON.parse(fs.readFileSync(HOURLY, "utf8")).rows.map(r => r.incidents);
const hourDiff = h.total.filter((v, i) => v !== published[i]).length;
const small = s => M.CATEGORY_ORDER.reduce((n, c) => n + s[c].filter(v => v > 0 && v < 3).length, 0);
console.log(`CCFD1 incidents ${incs.length} | without an hour ${h.missing} | without a day ${d.missing}`);
console.log(`Hours differing from the published hourly dataset: ${hourDiff} | cells of 1-2 calls: hour ${small(h.series)}, day ${small(d.series)}`);
if (incs.length !== G.incidentsTotal) fail(`Incident count ${incs.length} != incidentsTotal ${G.incidentsTotal}.`);
if (h.missing || d.missing) fail("Some incidents have no hour or day.");
if (hourDiff) fail("Hourly totals disagree with datasets/cad_incidents_by_hour.json.");
if (check) process.exit(0);

const src = fs.readFileSync(GIS_JS, "utf8");
const re = /^  const timeSummary = .*;$/m;
if (!re.test(src)) fail("No `const timeSummary = ...;` line in shared/cad-gis.js.");
fs.writeFileSync(GIS_JS, src.replace(re, () => `  const timeSummary = ${JSON.stringify(summary)};`));
console.log(`Updated ${path.relative(ROOT, GIS_JS)} (timeSummary only).`);
