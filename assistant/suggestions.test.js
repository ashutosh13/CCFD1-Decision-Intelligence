/* Run with:  node --test assistant/suggestions.test.js
   Every suggested-question bubble must be answerable from the data the PUBLISHED site has. QA found
   "Ask the data" offering day-of-week and time-on-call charts it could not draw (the sanitized incident
   table is not published), and the Graphics Agent offering an hour-of-day chart that needs the local
   detail file. Each bubble below declares what answers it; a new bubble without an entry fails. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { loadFacts, TOOL_SCHEMAS } = require("./tools.js");
const V = require("./viz-tools.js");
const Metrics = require("../shared/cad-metrics.js");
const GIS = require("../shared/cad-gis.js");

const ROOT = path.join(__dirname, "..");
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");

/* "Ask the data" bubbles: ASK.suggestions in index.html */
function askSuggestions() {
  const m = read("index.html").match(/suggestions:\s*(\[[\s\S]*?\])/);
  assert.ok(m, "ASK.suggestions not found in index.html");
  return Function(`return ${m[1]}`)();
}
/* Graphics Agent bubbles: CFG.suggestions in viz-panel.js */
function vizSuggestions() {
  const m = read("assistant/viz-panel.js").match(/suggestions:\s*(\{[\s\S]*?\n\s{4}\})/);
  assert.ok(m, "CFG.suggestions not found in assistant/viz-panel.js");
  return Object.values(Function(`return ${m[1]}`)()).flat();
}

/* What answers each Ask-the-data bubble: a published dataset (with the columns the question needs) or a tool. */
const ASK_BACKING = {
  "Which township has the most incidents?": { tool: "incidents_by_location" },
  "How does Scenario 3 & 4 compare with the baseline?": { tool: "run_scenario_34" },
  "What does a $250,000 funding increase do?": { tool: "run_scenario_1" },
  "Chart incidents by hour of day": { dataset: "cad_incidents_by_hour", dims: ["hour"], measures: ["incidents"] },
  "Chart revenue and spending by year": { dataset: "finance_by_year", dims: ["year"], measures: ["revenue", "spending"] },
  "Chart personnel vs contracted cost by year": { dataset: "personnel_vs_contracted", dims: ["year"], measures: ["personnel", "contracted"] }
};
/* What answers each Graphics Agent bubble on the published CAD layer. */
const VIZ_BACKING = {
  "Show EMS vs Fire calls by hour of day": { metric: "by_hour", categories: ["Medical (EMS)", "Fire / hazard"], field: "rows" },
  "Show call volume by day of week": { metric: "by_day_of_week", field: "rows" },
  "Which apparatus is busiest?": { metric: "apparatus" },
  "Show incidents by township": { metric: "by_township" },
  "Compare average time on medical vs fire calls": { metric: "time_on_call", categories: ["Medical (EMS)", "Fire / hazard"] },
  "Show time on outside-area calls by category": { metric: "outside_area", field: "outside_time_by_category" },
  "Compare baseline and Scenario 1 with $250,000 more a year": { compare: [{ scenario: "1", params: { funding_change: 250000 } }] },
  "Show projected revenue for the next 5 years": { projection: "baseline" },
  "Show projected deficit/surplus under each scenario": { compare: [{ scenario: "1" }, { scenario: "3&4" }] }
};

test("every Ask-the-data bubble is answerable from published datasets or tools", () => {
  const manifest = JSON.parse(read("datasets/index.json")).datasets;
  const toolNames = TOOL_SCHEMAS.map(t => t.name);
  for (const q of askSuggestions()) {
    const b = ASK_BACKING[q];
    assert.ok(b, `bubble "${q}" has no declared backing; add it to ASK_BACKING once it is answerable`);
    if (b.tool) { assert.ok(toolNames.includes(b.tool), `${q}: tool ${b.tool} missing`); continue; }
    const entry = manifest.find(d => d.id === b.dataset);
    assert.ok(entry, `${q}: dataset ${b.dataset} is not published`);
    assert.ok(!entry.remote, `${q}: dataset ${b.dataset} is server-side only`);
    const ds = JSON.parse(read(path.join("datasets", entry.file)));
    assert.ok(ds.rows.length > 0, `${q}: dataset ${b.dataset} has no rows`);
    b.dims.forEach(d => assert.ok(ds.dimensions.some(x => x.name === d), `${q}: ${b.dataset} has no "${d}" dimension`));
    b.measures.forEach(m => assert.ok(ds.measures.some(x => x.name === m), `${q}: ${b.dataset} has no "${m}" measure`));
  }
});

test("every Graphics Agent bubble is answerable on the published CAD layer (no local detail file)", () => {
  const t = V.createVizTools(loadFacts(), Metrics.fromPublished(GIS));
  for (const q of vizSuggestions()) {
    const b = VIZ_BACKING[q];
    assert.ok(b, `bubble "${q}" has no declared backing; add it to VIZ_BACKING once it is answerable`);
    const out = b.metric ? t.cad_metric(b.metric) : b.projection ? t.scenario_projection(b.projection) : t.compare_scenarios(b.compare);
    assert.notEqual(out.status, "error", `${q}: ${out.error}`);
    if (b.categories) b.categories.forEach(c => assert.ok(out.result.rows.some(r => b.metric === "by_hour" ? r[c] > 0 : r.category === c && r.calls_with_times > 0), `${q}: no ${c} data`));
    if (b.field) assert.ok((out.result[b.field] || []).length > 0, `${q}: ${b.field} is empty`);
  }
});

test("Ask the data does not offer the questions QA reported (its datasets have no weekday, time or Fire/EMS split)", () => {
  assert.doesNotMatch(askSuggestions().join(" | ").toLowerCase(), /day of (the )?week|time on|fire vs ems/);
});
