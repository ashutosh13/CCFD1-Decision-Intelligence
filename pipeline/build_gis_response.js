/* Adds the fire/EMS response for each published CCFD1 incident point to shared/cad-gis.js, so the
   published gis-map can show agencies, apparatus, response time and time on call, not just location.

   Reads data/cad-gis-detail.json (local, git-ignored; pipeline/build_gis_detail.py) and rewrites ONLY
   the `incidentResponse` line of shared/cad-gis.js. incidentPoints is left exactly as it is.

   Published per point (same order as incidentPoints):
     [agencies, apparatus]
     agencies  = fire/EMS agency codes on the call (apparatus and agency rows; never law enforcement or towing)
     apparatus = [org, unit, responseS, commitMin, sceneMin, dispatchOffMin, clearOffMin, dispatchBackfilled]
       - responseS, commitMin, sceneMin are null when shared/cad-metrics.js would exclude them (same rules:
         this script calls its prepare()).
       - dispatchOffMin / clearOffMin are minutes from the call's first valid dispatch, so the time on the
         call can be computed without publishing any clock time or date.
   NOT published: incident ID, date, clock time, hour, weekday, raw event type, disposition, law-enforcement
   or towing rows, exact coordinates.

   Matching: a point matches a CCFD1 (DIST) detail incident with the same category and the same location
   rounded to 3 decimals; any leftovers match the nearest unused incident of the same category.
   Prints counts only.

   Run:  node pipeline/build_gis_response.js            (writes shared/cad-gis.js)
         node pipeline/build_gis_response.js --check    (reports, writes nothing)
*/
"use strict";
const fs = require("fs"), path = require("path");
const ROOT = path.dirname(__dirname);
const GIS_JS = path.join(ROOT, "shared", "cad-gis.js");
const DETAIL = path.join(ROOT, "data", "cad-gis-detail.json");
const G = require(GIS_JS), M = require(path.join(ROOT, "shared", "cad-metrics.js"));
const check = process.argv.includes("--check");

if (!fs.existsSync(DETAIL)) { console.error(`Missing ${DETAIL}. Run python pipeline/build_gis_detail.py first.`); process.exit(1); }
const ds = M.prepare(JSON.parse(fs.readFileSync(DETAIL, "utf8")));
const pool = ds.incidents.filter(x => x.located && x.orgs.has(M.HOME_AGENCY));

const r1 = v => v == null ? null : Math.round(v * 10) / 10;
const r3 = v => Math.round(v * 1000) / 1000;
const key = (lat, lng, c) => `${r3(lat)}|${r3(lng)}|${c}`;

/* 1. exact match on rounded location + category */
const byKey = new Map();
pool.forEach(x => { const k = key(x.lat, x.lng, x.category); (byKey.get(k) || byKey.set(k, []).get(k)).push(x); });
const match = Array(G.incidentPoints.length).fill(null), used = new Set();
G.incidentPoints.forEach((p, i) => {
  const list = byKey.get(key(p[0], p[1], p[2]));
  if (list && list.length) { match[i] = list.shift(); used.add(match[i]); }
});
const exact = match.filter(Boolean).length;
/* 2. leftovers: nearest unused incident of the same category */
let nearestMaxM = 0;
G.incidentPoints.forEach((p, i) => {
  if (match[i]) return;
  let best = null, bd = Infinity;
  for (const x of pool) {
    if (used.has(x) || x.category !== p[2]) continue;
    const d = Math.hypot((x.lat - p[0]) * 111320, (x.lng - p[1]) * 111320 * Math.cos(p[0] * Math.PI / 180));
    if (d < bd) { bd = d; best = x; }
  }
  if (best) { match[i] = best; used.add(best); nearestMaxM = Math.max(nearestMaxM, bd); }
});

/* 3. build the published response per point */
const FIRE_EMS = new Set(["unit", "agency_summary"]);
let apparatusN = 0, withResp = 0, withCommit = 0;
const response = match.map(inc => {
  if (!inc) return [[], []];
  const orgs = [...new Set(inc.units.filter(u => FIRE_EMS.has(u.recordType)).map(u => u.org))].sort();
  const app = inc.units.filter(u => u.isApparatus);
  const first = Math.min(...app.filter(u => u.commitValid).map(u => u.dispatchMs));
  const rows = app.map(u => [
    u.org, u.unit,
    u.responseValid ? u.responseS : null,
    u.commitValid ? r1(u.commitmentMin) : null,
    r1(u.sceneMin),
    u.commitValid ? r1((u.dispatchMs - first) / 60000) : null,
    u.commitValid ? r1((u.clearMs - first) / 60000) : null,
    u.backfilled.includes("D") ? 1 : 0
  ]).sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
  apparatusN += rows.length; withResp += rows.filter(r => r[2] != null).length; withCommit += rows.filter(r => r[3] != null).length;
  return [orgs, rows];
});

console.log(`Published points ${G.incidentPoints.length} | CCFD1 located detail incidents ${pool.length}`);
console.log(`Matched exactly ${exact} | matched to nearest ${match.filter(Boolean).length - exact} (max ${Math.round(nearestMaxM)} m) | unmatched ${match.filter(x => !x).length}`);
console.log(`Apparatus rows ${apparatusN} | with valid response ${withResp} | with valid time committed ${withCommit}`);
if (match.some(x => !x)) { console.error("Some points have no source incident: not writing."); process.exit(1); }
if (check) process.exit(0);

const src = fs.readFileSync(GIS_JS, "utf8");
const re = /^  const incidentResponse = .*;$/m;
if (!re.test(src)) { console.error("No `const incidentResponse = ...;` line in shared/cad-gis.js"); process.exit(1); }
fs.writeFileSync(GIS_JS, src.replace(re, () => `  const incidentResponse = ${JSON.stringify(response)};`));
console.log(`Updated ${path.relative(ROOT, GIS_JS)} (incidentResponse only).`);
