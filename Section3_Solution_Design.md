# Section 3: Solution Design

This section describes the CCFD1 Decision Intelligence system as it is implemented in the project repository and its local
data folders. Every count in this section was recomputed from the files, or read from the code, on 4 December 2026. Statements
that could not be confirmed from the files are marked **[CONFIRM: ...]**.

---

## 3.1 System Architecture

### 3.1.1 Overall architecture and workflow

The system has three tiers, separated by what data each tier is allowed to hold:

1. **Local, private tier (offline).** Source documents and record-level data stay on the analyst's machine. Python scripts
   extract the CAD Daily Blotter PDFs, combine and validate the output, assign incidents to townships, and compute aggregates.
   Nothing in this tier is committed to git: `data/*`, `ccfd1.db`, `datasets.private/`, `datasets.candidate/`, `private/`,
   `inbox/` and `reports/` are all git-ignored.
2. **Published data tier (static files in the repository).** Aggregates only: five tidy datasets in `datasets/`, a registry of
   166 sourced scalar facts in `data/facts.json`, the township boundaries and a de-identified incident layer in
   `shared/cad-gis.js` / `assets/`, and the scenario engine `shared/engine.js`.
3. **Delivery tier.** GitHub Actions tests and publishes the static site to GitHub Pages. That site has two pages: the dashboard
   `index.html` and the CAD & GIS analysis page `gis-map/`. A Cloudflare Worker proxies the two AI assistants to the Anthropic API
   and also answers aggregate-only queries over one sanitized incident table. A Docker image bundles the site and the Worker for
   local use.

The intended refresh path is one command, `python run.py`, which performs eight steps and stops at the first failure:
(1) check setup, (2) extract new PDFs from `inbox/`, (3) validate and load into SQLite, (4) export datasets and build the
sanitized incident table with a PII scan, (5) run every test, (6) sync the assistant tool schemas and upload sanitized rows,
(7) assemble `site/`, (8) ask before committing and pushing. Pushing to `main` starts `.github/workflows/pages.yml`, which runs
the tests again, builds the site, publishes to Pages, deploys the Worker and pushes a multi-architecture Docker image.

**How the published CAD figures were actually produced.** The published CAD figures did not come through the SQLite path
described above. They came through a parallel path that runs outside `run.py`:

> Daily Blotter PDFs → extractor v13 (per-PDF CSVs) → `ocr-pipe/cad_blotter_combine_csvs.py` (combined CSVs) →
> `pipeline/build_gis_detail.py` (local `data/cad-gis-detail.json`, with township point-in-polygon) →
> `shared/cad-metrics.js` and three Node builders (`trim_gis_detail_ccfd1.js`, `build_gis_response.js`,
> `build_gis_time_summary.js`) → published `shared/cad-gis.js`.

The hourly dataset `datasets/cad_incidents_by_hour.json` says it was "seeded from the page's DATA.hourly". Its 24 values match
a recomputation from the combined CSVs exactly (see 3.2.3). Section 3.2.3 explains why the SQLite path cannot currently
reproduce these figures.

### 3.1.2 Integration of components

| Component | Files | Role | Integrates with |
|---|---|---|---|
| PDF extractor | `ocr-pipe/cad_blotter_extract_v13.py`, wrapper `ocr-pipe/blotter_extract.py` | Parses Daily Blotter PDFs into incident, unit-response, reconciliation and QA-log CSVs (pdfplumber, MIT) | `run.py` step 2; output read by the combine script and the ingest |
| Combine script | `ocr-pipe/cad_blotter_combine_csvs.py` | Merges monthly Fire and EMS files, applies the evaluation window, de-duplicates incidents and unit rows, writes `combine_log.csv` | Output read by `build_gis_detail.py` |
| Validator and ingest | `pipeline/validate_cad.py`, `pipeline/ingest_cad_export.py`, `pipeline/schema.sql` | Row-wise rules, then upsert into a 15-table SQLite schema; rejects logged as counts and rule names only | `run.py` step 3 |
| Dataset export | `pipeline/export_datasets.py`, `pipeline/datasets_lib.py` | Writes aggregate datasets to `datasets.candidate/`; schema validation mirrors `shared/dataset.js` | `run.py` step 4 |
| Sanitized table | `pipeline/clean_incidents.py` | One row per incident with identifying columns dropped; refuses to write if `scan_pii` fires | Worker KV via `worker/scripts/upload-data.mjs` |
| Finance builder | `pipeline/build_finance_dataset.py` | Builds `finance_by_year`, `personnel_vs_contracted`, `revenue_by_source_<year>` from a hand-prepared AFR CSV | Manual run |
| GIS builders | `pipeline/build_gis_detail.py`, `pipeline/*.js` | Township assignment, CCFD1 trim, published response and time-summary layers | `shared/cad-gis.js` |
| Scenario engine | `shared/engine.js` | Only place scenario math lives (Scenarios 1, 3 and 4) | `index.html`, `assistant/tools.js`, `assistant/viz-tools.js` |
| CAD metrics | `shared/cad-metrics.js` | Pure metric functions for the GIS page and the Graphics Agent | `gis-map/`, `assistant/viz-tools.js`, Node builders |
| Dataset query engine | `shared/dataset.js` | Validation and filter/group/aggregate over tidy datasets | Browser tools, Worker `/query` |
| Dashboard | `index.html` | Builds every figure from `datasets/` at load; no typed-in data literal | Engine, datasets, facts, assistants |
| GIS page | `gis-map/index.html` | Incident, apparatus, outside-area and station-coverage analysis | `cad-gis.js`, `cad-metrics.js`, public Valhalla routing server |
| Assistant tools | `assistant/tools.js`, `assistant/viz-tools.js`, `assistant/viz-panel.js` | Tool functions run in the browser and return `{result, sources, status}` | Worker (`/`, `/viz`) |
| Worker | `worker/src/index.js`, `system-prompt.js`, `viz-system-prompt.js`, `tool-schemas.js`, `viz-tool-schemas.js` | Fixed model, prompt and tool list; origin check, rate limit, request validation; aggregate `/query` | Anthropic Messages API, Workers KV |
| Build and deploy | `build_site.py`, `.github/workflows/pages.yml`, `docker/`, `start.sh` | Static site assembly, CI, Pages, Worker deploy, container image | GitHub, Cloudflare, GHCR |

The README and task brief call the Worker "worker.js". No such file exists: the Worker entry point is `worker/src/entry.js`,
which re-exports `worker/src/index.js`.

### 3.1.3 Architecture diagram

```mermaid
flowchart LR
  subgraph SRC["Sources, acquired manually"]
    A1["CAD Daily Blotter PDFs<br/>26 files, Fire + EMS<br/>Sep 2025 - Sep 2026"]
    A2["Gateway AFR PDFs 2011-2024<br/>Form 1 2027 budget"]
    A3["Payroll and timesheet aggregates<br/>partner statements, INPRS"]
    A4["Township boundaries<br/>ArcGIS export, simplified"]
  end

  subgraph LOCAL["Local and private: never published"]
    B1["Extractor v13<br/>pdfplumber word coordinates"]
    B2["Combine script<br/>window + Fire/EMS de-dup"]
    B3["Combined CSVs<br/>6,064 incidents<br/>23,064 unit rows"]
    B4["validate_cad + ingest<br/>SQLite ccfd1.db"]
    B5["export_datasets<br/>clean_incidents + PII scan"]
    B6["build_gis_detail.py<br/>point-in-polygon"]
    B7["Node builders<br/>trim, response, time summary"]
    B8["Financials workbook<br/>Scenario Requirements workbook"]
  end

  subgraph PUB["Published data layer: aggregates only"]
    C1["datasets/*.json<br/>5 datasets + index"]
    C2["data/facts.json<br/>166 facts with status"]
    C3["shared/cad-gis.js, assets/<br/>14 townships, 577 points"]
    C4["shared/engine.js<br/>scenario math"]
    C5["cad-metrics.js, dataset.js"]
  end

  subgraph DEL["Delivery"]
    D1["GitHub Actions<br/>tests, build_site, Pages"]
    D2["Dashboard index.html"]
    D3["gis-map page"]
    D4["Browser tools<br/>tools.js, viz-tools.js"]
    D5["Cloudflare Worker<br/>/ /viz /query /status"]
    D6["Anthropic Messages API<br/>claude-haiku-5-5"]
    D7["Workers KV<br/>rate limits, sanitized rows"]
  end

  A1 --> B1 --> B2 --> B3
  B1 -.->|"run.py path, blocked: see 3.2.3"| B4 -.-> B5
  B3 --> B6 --> B7 --> C3
  A4 --> C3
  A2 --> B8
  A3 --> B8
  B8 -->|"hand-maintained"| C1
  B8 -->|"hand-maintained"| C2
  B8 --> C4
  B5 -.->|"candidate, reviewed"| C1
  B5 -.->|"private rows"| D7
  C1 --> D1
  C2 --> D1
  C3 --> D1
  C4 --> D1
  C5 --> D1
  D1 --> D2
  D1 --> D3
  D2 --> D4
  D4 <-->|"messages, tool results"| D5
  D5 <--> D6
  D5 <--> D7
```

Solid arrows are the path that produced the published figures. Dashed arrows are the `run.py` SQLite path, which is built but
cannot currently reproduce the CAD figures (issues I-1 and I-2 in 3.2.3).

---

## 3.2 Data Acquisition & Preparation

### 3.2.1 Data sources

| # | Source | Form and access | What it feeds | Status in `facts.json` | Where it is held |
|---|---|---|---|---|---|
| S1 | Cass County E911 CAD Daily Blotter | 26 generated PDFs (13 months × Fire and EMS), September 2025 to September 2026; obtained by request, not an API | Incident counts, hour and weekday, location, call category, unit responses | `verified` (aggregates) | Local source folder outside the repository; `inbox/` for the pipeline |
| S2 | CAD Unit Log PDFs ("EMS UnitLog", "Fire UnitLog") | 2 PDFs in the same folder | Nothing: no script reads them | n/a | Local source folder. **[CONFIRM: whether these were meant to be used]** |
| S3 | Indiana Gateway Annual Financial Reports 2011–2024 | 14 yearly PDFs plus debt PDFs, downloaded manually; compiled into `private/CCFD1_Financials_2011-2024.xlsx` (sheets: Findings, Annual, Receipts, Disbursements, Fund Balances, Debt Issues, Debt Schedule, QA Log) | `finance_by_year`, `personnel_vs_contracted`, `revenue_by_source_2024` | `verified` | `private/` (git-ignored); outputs in `datasets/` |
| S4 | Gateway Form 1, 2027 budget proposal | Manual | `kpi.budget_2027` = $1,795,950 | `verified` | `facts.json`, `engine.js` |
| S5 | CCFD1 payroll transmittal (PPE 14 Aug 2026) and 2026 Master Time Sheet | Internal, aggregates only | Average salary $56,204, 12 line firefighters, overtime $61,569 | `verified` | `facts.json`, `engine.js` |
| S6 | Partner statements, project orientation, CCFD1 2025 annual report | Meetings and documents | Recurring revenue $1,160,192, end-2025 fund balance $1,624,691, 2027 AV $307,471,175, rate $0.2907, 4 posts, PERF 77 figures, "overtime never zero" | `partner_stated` | `facts.json` |
| S7 | INPRS PERF employer rate schedule | Public web page | 19.10% (2024), 20.30% (2025), 23.30% (2026), 26.50% (2027) | Reference | `engine.js` (`PERF`) |
| S8 | Township boundaries | ArcGIS layer "CCFD1_Township_Financial_2025_Joined", simplified (per the code comment) | 14 township polygons with a role: CCFD1 Core (Clay, Noble, Eel), Directly Involved (Clinton, Jefferson, Miami, Washington), Other Cass County (7) | Static | `assets/townships.json` = `shared/cad-gis.js` (identical). **[CONFIRM: original export file and simplification tolerance; no raw ArcGIS export is in the project]** |
| S9 | Station location | Geocoded 24 Nov 2026 with the U.S. Census Geocoder and checked against OpenStreetMap Nominatim (they agree within about 6 m) | Coverage tool origin | Documented in code | `shared/cad-metrics.js` |
| S10 | Road network drive times | Public Valhalla server (OpenStreetMap), called from the browser only when the user asks | 4/6/8/12-minute isochrones | Runtime only | Not stored |
| S11 | Team cost engine | `private/Scenario_Requirements_Workbook_v2.xlsx` (Cost Engine, Held Data, Sensitivity, Assumptions Register, Data To Find, and other tabs) | Payroll tax 7.65%, $0.40 ceiling, $150,000 household AV, rounding rules | Mixed | `private/`; constants in `engine.js` |

`facts.json` (generated 2026-11-04) holds 166 facts: 124 `verified`, 16 `partner_stated`, 19 `model_output` and
7 `placeholder`.

The task brief also mentions a **corrections** file. There are no corrections files anywhere in the repository or the source
folders, and no code reads or applies corrections. The closest equivalents are the "QA Log" sheet in the financial workbook
and the extractor's own `*_extraction_log.csv` and `*_unit_reconciliation.csv` outputs. **[CONFIRM: whether a corrections step
exists outside these folders]**

### 3.2.2 Extraction, cleaning and transformation

**CAD extraction (`cad_blotter_extract_v13.py`).** The PDFs carry a text layer, so the extractor reads words with pdfplumber
and does not run OCR. The tiered OCR plan in `ocr-pipe/PLAN.md` (Tesseract fallback, Docling/PaddleOCR) belongs to the legacy
`ocr_runner.py`, which `run.py` does not use.

- *Incidents.* The report is split into blocks by incident ID (pattern `20YY-NNNNNNNN`). From each block the extractor reads the
  event type, disposition, case number, create date/time, event location, latitude/longitude, station, and derived date, year,
  month, weekday and hour.
- *Coordinates.* Each coordinate is classed VALID, SOURCE_MISSING, NO_LABEL, INVALID or PARSE_FAILED. Swapped lat/long pairs are
  corrected.
- *Timestamps.* The extractor repairs a split year (for example "2 6" becomes "26") and treats an "HH:MM:SS PM" value with an
  hour above 12 as already being 24-hour time. A leading `*` (CAD backfill) is kept as a flag.
- *Unit responses (new in v13).* Version 12 used a table finder that silently dropped whole tables (346 rows found against about
  1,480 in the PDF). Version 13 instead locates the columns from each unit-table header row and assigns every word to a column by
  its x-position. It merges AM/PM continuation lines and assigns each table to the most recent incident block, including tables
  that continue onto the next page.
- *Unit row classes and QA.* Each row is classed `unit`, `agency_summary`, `law_enforcement` (LPD, CCSD, ISP) or `towing`.
  Exact repeat rows are removed. Out-of-order timestamps are kept and flagged, and the durations they would make negative are left
  blank. Each row gets a QA status: PASS, PARTIAL, NO_DISPATCH or REVIEW_TIME_ORDER. A per-incident reconciliation compares unit
  rows detected with rows written.

**Combine (`cad_blotter_combine_csvs.py`).** This script reads all 26 incident files and 26 unit-response files. It keeps the
window 2025-09-01 to 2026-09-30 and merges the Fire and EMS copies of the same incident. When copies differ, it keeps the copy
that has coordinates and records which blotters the incident appeared in (`source_groups`). It then de-duplicates unit rows on
(incident, unit, organization, dispatch time).

| Combine step (from `combine_log.csv`) | Incidents | Unit responses |
|---|---|---|
| Rows read from 26 files each | 8,922 | 38,392 |
| Outside the evaluation window | 0 | n/a |
| Fire/EMS duplicates merged or removed | 2,858 (32.0%) | 15,328 (39.9%) |
| Rows written | **6,064** | **23,064** |
| Sanity checks | 0 duplicate IDs; 2 incidents without unit rows | 0 orphan unit rows |

**Township assignment (`build_gis_detail.py`).** Each incident with a VALID coordinate is assigned to a township by a
ray-casting point-in-polygon test against the 14 boundaries in `shared/cad-gis.js`. The source coordinates are not modified. The
script drops event location, case number, source file and page. It writes `data/cad-gis-detail.json`, which is git-ignored.

**CCFD1 scope.** CCFD1 is CAD agency code `DIST`. An incident counts as a CCFD1 incident when any of its unit rows carries
`DIST`. `trim_gis_detail_ccfd1.js` applies this rule and replaces incident numbers with sequence IDs (C1, C2, ...). It refuses to
write unless the count equals `facts.json` `cad.incidents` (604).

**Published GIS layer.** Two Node scripts publish the CAD layer:

- `build_gis_response.js` publishes, for each map point, the responding fire/EMS agencies and their apparatus durations, using
  minute offsets with no clock times.
- `build_gis_time_summary.js` publishes counts by hour and by weekday per category. It refuses to write if the hourly totals
  differ from `datasets/cad_incidents_by_hour.json`.

Points are `[lat, lng, category]` with coordinates rounded to 3 decimals (about 100 m).

**SQLite path (`run.py`).** On this path, `validate_cad.py` applies 9 incident rules and 10 unit-response rules (ERROR or WARN).
A file is rejected if more than 5% of its rows fail. `ingest_cad_export.py` then upserts into `fact_incident` and
`fact_unit_response`, keyed on `incident_no`, and logs rejects as counts and rule names only. One earlier rule required
dispatch ≤ en route ≤ on scene ≤ clear to the second. According to the code comment it flagged 7,537 of 11,968 unit rows (about
63%), mostly from backfill and midnight rollover, so it was replaced by a day-level check. `clean_incidents.py` turns the
database into the sanitized table:

- *Kept:* hour, weekday, month, Fire/EMS group, call category from a 7-class regex vocabulary, `in_district`, township, and
  `duration_min`. Duration runs from the earliest dispatch to the latest clear, with midnight rollover handled and values over
  480 minutes set to null.
- *Dropped:* incident number, case number, free-text event type, address, coordinates, and every timestamp finer than the hour.

**Finance.** The Gateway AFR figures were reconciled into the private financial workbook. `build_finance_dataset.py` builds the
datasets from a hand-prepared CSV with the columns year, operating_revenue, operating_spending, ending_balance, personnel and
contracted. Operating figures exclude loan proceeds, interfund transfers and payroll pass-throughs. A search of the workbook found
11 of the 12 published finance values checked, all on the "Annual" sheet. The exception is "Interest and other", $98,815, which
does not appear there as a literal value. **[CONFIRM: how $98,815 was derived; the five sources sum to $1,279,648, $1 below
2024 operating revenue of $1,279,649]**

### 3.2.3 Data validation and limitations

**Validation built into the system**

- Schema validation of every dataset (`datasets_lib.validate`, mirrored in `shared/dataset.js`). A row may hold only declared
  columns, statuses are restricted to four values, and duplicate keys are rejected.
- A PII scan (`datasets_lib.scan_pii`) on column names (name, phone, address, case, incident ID, lat/long, ...) and on values
  (phone, email, street address and incident-number patterns).
- Page-load cross-check: every fact with a `check` path is compared with the value the page displays, and mismatches go to the
  console.
- A parity test (`shared/dataset.test.js`) asserts that `index.html` holds no copy of the data.
- Builders refuse to write on any count mismatch (604 incidents, hourly totals, unmatched map points).
- Test results on 4 Dec 2026: `pytest pipeline/tests` **18 passed**; Node suites (dataset, cad-metrics, tools, chart, viz-tools,
  suggestions) **64 passed**; Worker `npm test` **22 passed**.

**Recomputation from the combined CSVs.** A local script printed aggregates only and never a field value. Its results:

| Measure | Recomputed | Published | Match |
|---|---|---|---|
| CCFD1 (DIST) incidents, 16 Sep 2025 – 16 Sep 2026 inclusive | 604 | 604 (`cad.incidents`) | Yes |
| Share of all CAD incidents that are CCFD1 | 604 / 6,064 = 10.0% | n/a | n/a |
| Incidents by hour (24 values) | Identical to `cad_incidents_by_hour.json`; peaks of 38 at 09:00 and 16:00, low of 8 at 05:00 | Same | Yes, all 24 |
| Daytime share, 06:00–17:59 | 378 / 604 = 62.6% | 63 (`cad.daytime_share`) | Yes (rounded) |
| Incidents by weekday | Mon 73, Tue 82, Wed 97, Thu 94, Fri 103, Sat 74, Sun 81 | `timeSummary` in `cad-gis.js` | Yes, totals 604 |
| Category (Medical / Fire-hazard / Vehicle / Other / Unclassified) | 300 / 138 / 135 / 31 / 0 | `timeSummary`: 300 / 138 / 135 / 31 / 0 | Yes |
| Located CCFD1 incidents (VALID coordinates) | 577 (95.5%); 27 have none | 577 map points | Yes |
| Inside the District (Clay 149, Noble 156, Eel 144) | **449** | **451** (`cad.location.0`) | **No (−2)** |
| Washington Township contract area | 53 | 53 | Yes |
| Outside the District (Jefferson 36, Clinton 17, other 22) | **75** | **73** (`cad.location.2`) | **No (+2)** |
| No location in CAD | 27 | 27 | Yes |

The by-location dataset is hand-maintained. Its split disagrees by two incidents with both the CSV recomputation and the
published map points: running `shared/cad-gis.js` township assignment on the 577 published points also gives 449 / 53 / 75. The
dashboard's "Responses outside the District" panel (73) and the GIS page (75) therefore show different outside counts.
**[CONFIRM: which split is correct; if the code is right, correct `datasets/cad_incidents_by_location.json` and
`cad.location.*` / `cad.outside.*` in `facts.json`]**

**Data quality found in the CAD extract**

| Issue | Count (source) | Handling in code |
|---|---|---|
| Incidents with no coordinates | 623 SOURCE_MISSING + 2 NO_LABEL of 6,064 (10.3%); 27 of 604 CCFD1 incidents | Counted in totals and shown as "No location in CAD"; excluded from maps and coverage |
| Incidents missing a disposition | 343 of 6,064 (5.7%) | Kept; WARN only |
| Unit rows with out-of-order timestamps | 123 rows REVIEW_TIME_ORDER (combined); 193 time_order anomalies in the per-PDF logs, before de-duplication | Values kept; affected durations left blank; excluded from response and commitment metrics |
| Unit rows missing one or more timestamps | 11,016 PARTIAL (47.8% of 23,064); 2 NO_DISPATCH | Kept; metrics use only valid pairs |
| Fully timed unit rows | 11,923 PASS (51.7%) | n/a |
| CCFD1 apparatus rows | 715 DIST `unit` rows: 600 PASS, 110 PARTIAL, 5 REVIEW_TIME_ORDER | Same rules |
| Incidents with no unit rows in the PDF | 3 in per-PDF reconciliation; 2 after combining | Logged |
| Unit row record types (combined) | unit 11,219; agency summary 7,598; law enforcement 3,805; towing 442 | Law enforcement and towing excluded from fire/EMS metrics |
| Possible duplicate apparatus names | DIST "TK201" and "TANK201"; LFD "EMERGENCY 10" (possibly truncated) | Not merged; flagged on the GIS page |
| Category rule quirk | "FALLS/ACCIDENTS MED" is classed as Vehicle accident | Kept as published; documented in `cad-metrics.js` |

**Issues found in the implementation, and statements in `CLAUDE.md` that the files do not support**

| ID | Finding | Evidence | Effect |
|---|---|---|---|
| I-1 | The SQLite ingest cannot accept extractor v13 output. `validate_cad.py` requires the column `qa_time_status`, but v13 writes `qa_status`. | Header check on all 26 per-PDF `*_unit_responses.csv` files returns `missing_column:qa_time_status` (ERROR) | `run.py` step 3 would stop on every folder. **[CONFIRM by a dry run]** |
| I-2 | `export_datasets.py` has no agency filter. `fact_incident` has no agency column, and the docstring's `--agency DIST` option is not implemented. | Code | Exported hourly counts would cover every agency (about 6,064 incidents), not CCFD1's 604 |
| I-3 | `CLAUDE.md` step 2 names `pipeline/export_facts.py` and a staged `data/facts.candidate.json`. Neither exists; the export writes datasets to `datasets.candidate/`. | File listing | The runbook is out of date |
| I-4 | `CLAUDE.md` step 5 says "update the matching `DATA` values in `index.html`", but its own Rules section and the page say there is no `DATA` literal. Figures are built from `datasets/` at load. | `index.html` lines 641–670 | Internal contradiction in `CLAUDE.md` |
| I-5 | `CLAUDE.md` says finance figures "live only in `DATA`". They now live in `datasets/*.json` (built by `build_finance_dataset.py`). The `fact_financial_year` loader does not exist, as stated. | `datasets/`, `pipeline/` | Partly out of date |
| I-6 | `CLAUDE.md` blocker 1 says there is no township spatial join. One exists in `build_gis_detail.py`, in the browser (`cad-gis.js` `townshipAt`) and in `cad-metrics.js`, but not in SQLite or `clean_incidents.py`, where `in_district` is still "unknown". | Code | Location counts can be derived, just not on the SQLite path |
| I-7 | `CLAUDE.md` forbids exporting "lat/long of single incidents", yet `shared/cad-gis.js` and `assets/incident_points.json` publish 577 single-incident points rounded to about 100 m. Each carries a category, responding agencies and apparatus durations. | Published files | Deliberate de-identification per the code comments, but it conflicts with the rule as written. **[CONFIRM: privacy sign-off from CCFD1]** |
| I-8 | The Data Agent's system prompt describes `cad_incidents_clean`, but `datasets/` has no schema file for it, and neither `ccfd1.db` nor `datasets.private/` exists locally. | File listing | That table is probably not live for the assistant. **[CONFIRM: whether rows were uploaded to Workers KV]** |
| I-9 | Two category vocabularies exist: a 7-class regex in `clean_incidents.py` (Medical, Vehicle crash, Fire, Alarm, Hazard, Service, Other) and a 4+1-class lookup in `cad-metrics.js` (M, F, V, O, U). | Code | The same incident can be categorized differently in the two assistants |
| I-10 | Scenario input ranges differ: page sliders allow 4–6 posts and −10% to +10% salary; the assistant tool allows 4–8 posts, 12–32 firefighters and 0% to +10% salary. | `index.html`, `assistant/tools.js` | The assistant can run cases the page cannot show, and the reverse |
| I-11 | The health premium default differs: engine and page use $10,000 (assumption); `facts.json` `eng.health_premium` is $0 (placeholder). | `engine.js`, `facts.json` | Sources dialog and engine disagree |
| I-12 | The finance panel title says "2011–2025", but the data covers 2011–2024 (the 2025 AFR is a listed gap). | `index.html` line 427 | Labelling |
| I-13 | `build_gis_detail.py` defaults to a hard-coded local folder on one machine, and its docstring names an old combine-script filename. | Code | Portability |
| I-14 | Period boundary: the published period "2025-09-16 to 2026-09-16" includes both end days (604). `export_datasets.py` treats `--end` as exclusive, so `--end 2026-09-16` gives 603. | Recomputation | Easy to misapply |

**Other limitations**

- *Coverage of the data.* One CAD year; finance through 2024 only (2025 AFR pending, `gap.afr_2025`). Several key inputs are
  partner-stated and unverified: recurring revenue, end-2025 fund balance, AV and the current rate.
- *Recurring revenue.* The $1,160,192 basis is $119,457 below 2024 AFR operating revenue, and its basis is not traced. The page
  itself carries a "sourcing open item" comment.
- *Response time.* No dispatch-to-arrival response-time metric is published as a planning figure (`gap.response_time`).
  "Time on call" is earliest dispatch to latest clear.
- *Aid type.* The CAD does not distinguish automatic aid from mutual aid.

---

## 3.3 Technical Approach & Methodology

### 3.3.1 Financial and operational analysis

**Financial.** The analysis is descriptive and uses Gateway AFR operating figures for 2011–2024:

- *Operating balance.* Spending exceeded revenue in 2011, 2012, 2013, 2019, 2023 and 2024. The largest shortfalls were 2023
  ($1,806,802 spent against $1,238,278 received, a $568,524 shortfall) and 2024 ($1,524,669 against $1,279,649, a $245,020
  shortfall).
- *Ending balance.* It peaked at $1,932,643 in 2023 and fell to $1,687,623 in 2024. The 2024 fall equals that year's operating
  shortfall. In 2019 and 2023 the balance rose despite an operating shortfall, which is consistent with non-operating receipts
  that the operating series excludes. **[CONFIRM against the "Debt Issues" sheet]**
- *Staffing model.* Contracted service fell from $727,980 (2019) to $57,217 (2020), when personnel cost rose from $1,300 to
  $565,791: the District moved from contracting to employing its own staff. Personnel cost reached $800,075 in 2024.
- *Revenue mix, 2024.* Property tax $882,965 (69.0% of the listed sources), local income tax $212,041 (16.6%), interest and
  other $98,815 (7.7%), vehicle excise $64,785 (5.1%), fire protection contracts $21,042 (1.6%).
- *Planning baseline.* 2027 budget $1,795,950 minus recurring revenue $1,160,192 gives a **structural gap of $635,758**. The
  end-2025 fund balance is $1,624,691 (partner-stated), $307,952 below the 2023 peak.

**Operational.** CAD metrics are computed by pure functions in `shared/cad-metrics.js`. Incident-level and unit-level measures
are never mixed: incident counts are never multiplied by the number of responding units.

- *Incident measures:* counts by hour, weekday, category, township and service area.
- *Unit measures:* apparatus workload, and time committed (first dispatch to last clear). A row with any out-of-order timestamp
  is excluded from all duration measures.

Over the CAD year the main results are:

- 604 CCFD1 incidents, of which 62.6% were created between 06:00 and 17:59.
- 300 medical, 138 fire/hazard, 135 vehicle accident and 31 other.
- Of the 577 located incidents, 502 (87.0%) were inside the service area (District or Washington contract area) and 75 (13.0%)
  were outside.
- 19 fire/EMS agencies appear on CCFD1 calls.

Logansport Fire (LFD) activity in the CCFD1 area is reported separately. City limits are not in the project data, and the City
of Logansport lies within Eel Township.

### 3.3.2 Scenario modeling methodology

All scenario math is in `shared/engine.js`. The dashboard panels, the Data Agent and the Graphics Agent all load this same file,
so they cannot disagree. Results are **planning comparisons, not forecasts**: expenses and other revenue are held flat, and tax
rates are gross, before circuit-breaker caps. Scenarios 2 (township contributions) and 5 (levy controls) were dropped for lack of
data (commit `962b0ad`). The assistants answer them with a standard "insufficient data" refusal.

**Engine constants and derived values**

| Input | Value | Status |
|---|---|---|
| Average line salary | $56,204 | verified (payroll aggregate) |
| Line firefighters | 12 | verified |
| Continuously staffed posts today | 4 | partner-stated |
| Payroll tax | 7.65% (truncated to whole dollars: $4,299) | verified |
| Post hours per year / FLSA hours per FTE | 8,760 / 2,756 → **3.179 FTE per post** (derived, never hard-coded) | derived |
| Loaded cost today | $56,204 + $4,299 = $60,503; × 12 = **$726,036** baseline personnel | derived |
| Structural overtime today | (4 × 3.179 − 12) × 2,756 = **1,968 hrs**, costed at 1.5 × hourly rate = **$60,201** | model output |
| Overtime recorded in the 2026 timesheet | $61,569 (implies about 2,013 hrs); reference only, not used in the math | verified |
| Prior-year overtime per firefighter | 1,968 / 12 = **164 hrs** (Scenario 4 only) | partner-stated principle |
| PERF 77 employer rate | default 23.3% (2026); slider 20–30%; INPRS 2027 rate 26.5% | partner-stated; 2026 value inconsistent on INPRS page |
| Health premium per employee | default $10,000; slider $0–30,000 | assumption (no insurance or quote exists) |
| 2027 assessed value / current rate / ceiling | $307,471,175 / $0.2907 per $100 / $0.40 | partner-stated |
| Household AV | $150,000 | placeholder (illustration) |
| Fund balance, end 2025 | $1,624,691 | partner-stated |

**Scenario 1: Funding change (`fundingEngine`).** *Inputs:* new funding from −$500,000 to +$1,000,000, recurring or one-time
(year 1 only); one revenue source changed by −50% to +50% of its 2024 amount; optionally start from the staffing scenario's gap.
*Method:*

- Recurring change = funding (if recurring) + source effect.
- Year-1 gap = starting gap − all revenue change; later years' gap = starting gap − recurring change.
- The fund balance is drawn down from $1,624,691 over 2026–2030, and the first year below $0 is reported.

*Outputs:* adjusted recurring revenue, resulting annual gap, the 2026–2030 balance path, and years of fund balance.

**Scenario 3: Staffing increase.** *Input:* posts staffed. The page allows 4–6; the assistant allows 4–8. *Method:*

- Firefighters needed = ⌈posts × 3.179⌉ (16 for 5 posts, 20 for 6).
- Hires = firefighters − 12.
- Layer 2 cost = hires × loaded cost per employee.
- Structural overtime is computed separately for the baseline and the scenario, then differenced. Zero scenario overtime is a
  target pending partner review.

**Scenario 4: Compensation (`costEngine`, `otPerPerson: true`).** *Inputs:* base salary adjustment, PERF 77 on/off and rate, and
health premium. *Method:*

- Loaded cost per employee = salary + PERF (salary × rate) + payroll tax + premium. Only base salary is pensionable.
- Layer 1 = 12 × loaded cost − $726,036.
- Overtime = employed firefighters × 164 hrs, following the partner's statement that overtime is never zero.
- Resulting gap = $635,758 + total change.
- Additional rate = gap / AV × 100: the rate needed to fund the whole resulting gap.
- Household impact = $150,000 / 100 × additional rate.

**Combined view.** The shared "Fund balance, projected" and "Spending by type, 2027" panels feed the Scenario 3 result into
Scenario 1. On the page, the Scenario 3 result already includes the Scenario 4 controls (PERF, premium, salary), but it uses the
structural-overtime rule, not the per-person rule.

**Scenario outputs (computed by running `shared/engine.js`)**

| Case | Key inputs | Total annual change | Resulting gap | Years of fund balance | Other outputs |
|---|---|---|---|---|---|
| Baseline | 4 posts, 12 FF, no PERF, $0 premium | $0 | $635,758 | 2.56 | Balance 2026 $988,933; 2027 $353,175; 2028 −$282,583 (first year below $0) |
| Scenario 1: close the gap | +$635,758 recurring | n/a | $0 | No drawdown | Balance stays at $1,624,691 |
| Scenario 1: property tax +50% | +$441,483 recurring | n/a | $194,275 | 8.36 | Positive through 2030 ($653,316) |
| Scenario 3: posts only | 5 posts, no PERF, $0 premium | +$181,811 (4 hires $242,012; overtime −$60,201) | $817,569 | 1.99 | 16 firefighters |
| Scenario 3: 6 posts | 6 posts, no PERF, $0 premium | +$423,823 | $1,059,581 | 1.53 | 20 firefighters |
| Scenario 3 as shown on page (defaults) | 5 posts, PERF 23.3%, $10,000 premium | +$551,347 | $1,187,105 | 1.37 | Loaded cost per FF $83,599; Layer 1 $277,152; Layer 2 $334,396 |
| Scenario 4: PERF only | 4 posts, PERF 23.3%, $0 premium | +$157,152 | $792,910 | 2.05 | PERF $13,096 per FF |
| Scenario 4: page defaults | 5 posts, PERF 23.3%, $10,000 premium, per-person overtime | +$631,615 (overtime +$20,067: 2,624 hrs) | $1,267,373 | 1.28 | Additional rate $0.4122; total rate $0.7029; household +$618.29/yr (+141.8%); personnel total $1,417,852; health $160,000 (11.3%) |
| Combined (Scenario 1 starting from the Scenario 3 page default) | no new funding | n/a | $1,187,105 | 1.37 | Balance falls below $0 in 2027 |

Even the baseline needs an additional gross rate of $0.2068 per $100 AV (+$310.15 a year for a $150,000 household) to close the
structural gap, because the additional rate funds the entire resulting gap.

### 3.3.3 Geographic analysis

- **Boundaries and roles.** The 14 Cass County township polygons come from the ArcGIS layer and were simplified and embedded once
  in `shared/cad-gis.js`. The dashboard map and the GIS page draw the same object, so they cannot disagree. The `EMBEDS` slots in
  `index.html` for live ArcGIS embeds are all empty, so every map is drawn locally.
- **Township assignment.** A ray-casting point-in-polygon test, with holes and multipolygons handled, is implemented identically
  in Python (`build_gis_detail.py`) and JavaScript (`cad-gis.js`, `cad-metrics.js`).
- **Service-area classification.** District = Clay, Noble, Eel; contract = Washington; everything else is outside; incidents
  with no coordinates are "unknown".
- **Published de-identified layer.** 577 points (Medical 286, Fire/hazard 131, Vehicle 129, Other 31), rounded to about 100 m.
  Each point carries its responding fire/EMS agencies and 1,536 apparatus rows in total (response seconds, time committed,
  on-scene minutes, offsets from the first dispatch). Each point was matched to its source incident on rounded location and
  category, with the nearest same-category incident used for any leftovers. Hour and weekday counts are published only as
  whole-period tables that are not linked to points.
- **Station coverage.** The CCFD1 station (1444 Holland St, geocoded to 40.76235, −86.38286) is sent to the public Valhalla
  isochrone service for 4, 6, 8 and 12-minute drive-time areas. Incidents are then binned by band. These are standard car speeds
  on OpenStreetMap roads, not emergency response times, and only the station coordinates leave the browser.

### 3.3.4 Dashboard design and development

- **Static, data-driven page.** `index.html` holds no data literal. At load it fetches `datasets/index.json`, five datasets,
  `assets/townships.json` and `assets/incident_points.json`, and builds a `DATA` object from them. If a dataset fails to load,
  its panel falls back to a labelled sample visual. A parity test enforces that the page holds no copy of the data.
- **Layout.** A top strip shows the revenue/cost/gap visual, revenue by source, and the service map with a link to the full GIS
  page. An overview tab shows receipts and disbursements, responses outside the District, and incidents by hour. Further tabs
  hold Scenario 1, Scenario 3 and Scenario 4, then "Ask Data Agent" and "Ask Graphics Agent". Shared panels for projected fund
  balance and 2027 spending by type follow whichever scenario is active.
- **Provenance in the interface.**
  - Real-data panels have a green outline and model-output panels an amber outline.
  - Each panel's Sources dialog reads `facts.json` (source, detail, status).
  - The console reports whether every mapped number matches the facts registry.
  - The footer shows the dataset manifest's update date.
- **Technology.**
  - Charts: vanilla JavaScript with inline SVG for most panels; Highcharts 12.6.2 core, loaded from a CDN with subresource
    integrity, for assistant-built charts.
  - Hosting: GitHub Pages for the site; Docker (`ghcr.io/.../ccfd1`) for a local container that serves `site/` and runs the
    unchanged Worker code under `/ask`.
- **GIS page (`gis-map/`).** It loads the local detail file if present (analyst use). Otherwise it falls back to the published
  layer, shows a banner, and hides filters the published layer cannot apply. It provides summary, hour/weekday, time-on-call,
  outside-area, busiest apparatus, Logansport mutual aid and station coverage views.

---

## 3.4 AI Methods & Implementation

### 3.4.1 AI technologies and methods used

| Method | Where | What it does |
|---|---|---|
| Large language model with tool use (function calling) | Worker → Anthropic Messages API, model `claude-haiku-5-5` | Interprets the question, picks tools, writes a 2–5 sentence cited answer |
| Client-side tool execution (retrieval over a curated registry) | `assistant/tools.js` (12 tools), `assistant/viz-tools.js` (13 tools) | Every number comes from `facts.json`, `datasets/`, `engine.js` or `cad-metrics.js`, never from the model |
| Provenance and status propagation | Tool envelope `{result, sources, status}` | A result carries the weakest status of what it depends on (verified > partner-stated > model output > placeholder); the prompts require citations in brackets |
| Validated, deterministic chart generation | `build_chart` (Data Agent), `show_chart` (Graphics Agent) | The model names a dataset or tool and the chart roles; the browser re-runs the query and builds the chart. Limits: at most 200 points, one series for pie, trial render before display |
| Scope control | `unsupported` tool, fixed system prompts | Standard refusal for response-time projections, Scenarios 2 and 5, and record-level or personal data |
| Privacy-preserving aggregate queries | Worker `POST /query` | Aggregates only (no `select`); any group with fewer than 3 incidents is hidden |

**Non-AI by design.** PDF extraction, data cleaning, call categorization (lookup table and regex), township assignment and all
scenario projections are deterministic code. No machine-learning model is trained or used for prediction. `ocr-pipe/PLAN.md`
rules out hosted OCR and LLM reading of the source documents because the 911 records contain PII.

The two agents are:

- **Ask Data Agent** (`POST /`): 12 tools, namely get_fact, search_facts, list_datasets, query_dataset, build_chart,
  finance_by_year, incidents_by_location, incidents_by_hour, run_scenario_1, run_scenario_34, compare_to_baseline and
  unsupported.
- **Ask Graphics Agent** (`POST /viz`): 13 tools. It shares the fact, finance, location, hour, scenario and unsupported tools,
  and adds cad_metric, scenario_projection, compare_scenarios and show_chart. It has no list_datasets, query_dataset or
  build_chart.

### 3.4.2 Model and technology selection rationale

What the code establishes:

- **Claude Haiku (`claude-haiku-5-5`), `max_tokens` 1,536, `effort: "low"`.** The code comment says low effort keeps answers
  within 1,536 tokens. The deterministic tools do all the arithmetic, so the model only has to route questions and summarize.
  **[CONFIRM: the team's stated reasons for choosing Haiku over a larger model, e.g. cost per question, latency, rate-limited
  public use]**
- **Cloudflare Worker as a thin proxy.** The API key stays server-side as a Worker secret and never reaches the browser. The
  model, system prompt and tool list are fixed on the server; the browser may send only `messages`.
- **Tools run in the browser.** Tools operate on the same static aggregates the page shows, so the assistant cannot see more data
  than the public page.
- **pdfplumber (MIT) over PyMuPDF (AGPL).** PyMuPDF was removed because of the restrictions its licence places on public use
  (README; commit `793f024`).
- **SQLite for the proof of concept.** No install, a single file, real SQL with constraints, and the same schema moves to
  Postgres later (`POC_DATABASE_PLAN.md`).
- **Static JSON on GitHub Pages.** No server is needed to view the dashboard.
- **Highcharts core only.** No modules, served from a CDN with an integrity hash.

### 3.4.3 Implementation approach

```mermaid
sequenceDiagram
  participant U as User
  participant B as Browser (index.html + tools.js)
  participant W as Cloudflare Worker
  participant A as Anthropic API (Haiku)
  U->>B: Question
  B->>W: POST / {messages}
  W->>W: Origin check, rate limit (20 per 10 min per hashed IP), validate body
  W->>A: Fixed model, system prompt, tools + messages
  A-->>W: tool_use (e.g. run_scenario_34)
  W-->>B: Response JSON unchanged
  B->>B: Run tool locally on facts/datasets/engine
  B->>W: messages + tool_result {result, sources, status}
  W->>A: Forward (at most 8 tool round trips per question)
  A-->>B: Final text with [source] citations
  B->>U: Answer, chart pane, sources
```

Worker safeguards (`worker/src/index.js`; 22 tests):

- *Origin and route.* Only the Pages origin is allowed (local runs get their own origin from `docker/server.mjs`), and a request
  must be a POST to a known route.
- *Request body.*
  - Size caps: 20 KB (40 KB for `/viz`), at most 60 messages, roles must alternate, and no assistant prefill is allowed.
  - Forbidden fields: `system`, `tools`, `model`, `max_tokens`, `thinking`, `stream` and similar fields are rejected.
  - Allowed content: images, documents and `cache_control` are rejected, and tool names must be on the route's list.
- *Rate limits.* 20 requests per 10 minutes per hashed IP, kept in KV with an in-memory fallback. `/query` allows 60 requests per
  10 minutes with a 4 KB body cap.
- *Errors and logging.* Error messages are fixed short strings. The key is never logged or returned. `GET /status` reports only
  whether the key works.

The sanitized incident rows, if uploaded, live in Workers KV under `data:<id>` and are answered only as suppressed aggregates.

### 3.4.4 Technical assumptions and constraints

- **Grounding depends on the registry.** The assistants are only as accurate as `facts.json` and `datasets/`. The I-* issues in
  3.2.3 pass straight through: for example, the Data Agent's `incidents_by_location` returns 73 outside incidents, while the
  Graphics Agent's `cad_metric` over the published layer gives 75.
- **Status labels are inherited, not checked.** A partner-stated input stays partner-stated, and scenario results are always
  `model_output`. The model is told to say so, but nothing validates the wording of its prose after generation.
- **No record-level data reaches the model.** This holds for the tools as built. The published per-point layer (I-7) is
  reachable through `cad_metric` as aggregates only.
- **Availability.** The assistant needs a valid Anthropic key and the Worker deployment. If the Worker is unavailable, the panels
  hide or show a fixed message and the rest of the dashboard works. The Graphics Agent on the public site uses the published
  layer, so it has no clock times or dates per incident.
- **External services.** The Anthropic API, Cloudflare Workers and KV (Free plan, with limited KV writes per the code comment),
  GitHub Pages and Actions, the jsDelivr CDN, and the public Valhalla server, which has no service-level agreement.
- **Not covered by the AI layer:** response-time analysis, Scenario 2 and 5, any forecast beyond the 2026–2030 planning
  projection, and policy, legal or financial recommendations, which the system prompts forbid.
