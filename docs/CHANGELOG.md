# Changelog

All notable changes. Versions follow [Semantic Versioning](https://semver.org/). Releases up to v1.4.8 were tagged by commit message only; their entries below are reconstructed from git history.

## [Unreleased] – World Heritage tour (prepared 2026-12-17)

The first playable tour next to the five levels: **მსოფლიო მემკვიდრეობა (UNESCO)**, code `world_heritage`. `backend/package.json` is not bumped yet; choose the version when releasing.

### New features
- A sixth card on the home screen, open to every player. Same engine, sessions, scoring (×1), repeat window and result screen as Levels 2–5.
- **81 questions** (`backend/content/questions/tour-world-heritage.json`): Georgia 7, ancient sites 19, architecture and engineering 10, historic cities 11, sacred places 7, natural 16, mixed 11. Six existing question types; answer modes `options`, `map_single`, `pairs`.
- Every answer shows the explanation, a "Did you know?" fact and a "Read more" link to the UNESCO page of the site. Questions may now have `funFact` and `reference`; answers to questions without them are unchanged.
- 61 heritage sites in the knowledge base (`heritage_site`, relation `located_in`), source `unesco_whc`. Existing Discoveries (Baikal, Grand Canyon, Kilimanjaro, Everest...) appear automatically.

### Changes
- **Tours stand outside the geography progression.** `game_modes.config.countsTowardsLifetimeScore = false` keeps a mode's results out of the lifetime score, and the tour's number is 11, so `user_profiles.level` can't move. Modes without the key count as before.
- `GET /levels`: each level has `countsTowardsScore`. `GET /me/stats`: `unlockedLevels` / `completedLevels` list the numbered levels only.
- `health_check.sql`: still requires exactly five levels with their rules (numbers below 11) and checks the tour separately.

### Database / API changes
- Migration `20261217000000_world_heritage_tour` (**additive**): nullable `question_bank.fun_fact` and `reference_url` with CHECKs; one `game_levels` row and one `game_modes` row. No existing row changes.
- `POST /sessions/:id/answers`: optional `funFact`, `referenceUrl`. `POST /internal/question-drafts` accepts `funFact`, `reference`.

### Tests
`npm test`: **138 passing** (18 new in `test/world-heritage.test.js`; `levels.test.js` compares the five numbered levels separately from the tour). `content:check` OK; the 168 earlier questions keep their content hash, so importing doesn't touch them. Browser check (Chrome, 390×780, local API on PGlite): a full tour game and a full Level 1 game through the UI, all answer modes, no page errors. Not run: `prisma validate` / `migrate diff` (the engine download was blocked in the build environment).

### Deployment
[DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#world-heritage-tour-deployment).

### Known issues
- AI-assisted content, checked against UNESCO texts but **not yet by a person**: spot-check before importing to production.
- The tour's name is Georgian; questions and the rest of the interface are English, like the other levels.
- Anything outside this repository that sums `game_results.score` itself (for example an n8n workflow reading the database) must leave out modes with `countsTowardsLifetimeScore = false`.
- The public documentation (`docs-site/versions/`) doesn't describe the tour yet; notes are in `NEXT.md`.

## [2.4.0] – unreleased (prepared 2026-11-28): Discovery System

A shared Discovery System for every game: after each answered round, a few short, sourced extras related to the round. Purely additive: no change to answering, scoring, multipliers, progression or results.

### New features
- **Discoveries after every round, in every level** (Level 1 and Levels 2–5). Up to 5 related items (limit 1–7), new ones first, never repeated within a game, never unrelated "filler". Items with a real location appear as purple diamonds on the map; all appear as "✦ Discover" chips under Next. A sheet shows image, description, "Did you know?" fact, source, image credit, "📍 Show on map" and "Read more ↗" (Telegram `openLink`).
- **One shared engine** (`backend/src/engine/discovery.js`, pure) and **service** (`backend/src/services/discovery.js`) behind **one endpoint** (`POST /api/discoveries`) and **one client module** (`Discovery` in the template, `makeMap().discover()`). Games only describe the round; Levels 2–5 don't even do that (the server derives it from the answered question).
- **Content**: `backend/content/discovery/geography.json`, 59 verified items (35 on the map, 24 cards; 53 with freely licensed Wikimedia Commons images), restating only facts already verified in the knowledge base. Validated by `content:check`, imported by `content:import`.
- **History** per player and item (`discovery_views`): what was shown and opened, used to vary selections.
- **AI drafts**: `POST /api/internal/discovery-drafts` (validated, `in_review`, never shown) and `npm run discoveries -- list|show|approve|reject`.
- **Localization model**: a translation table with fallback (exact → base language → English → any); category labels in the engine.
- **New-game support**: a game mode declares `config.discovery.subject` (or `enabled: false`); tested with a hypothetical chemistry game.

### Changes
- `makeMap()`: a Discovery marker layer (under the game's own markers and labels), `discover()`, `clearDiscover()`, `focusPoint()`; `clear()` also clears Discovery markers. Pan, pinch, wheel and taps behave as before.
- Telegram Back closes an open Discovery sheet first; any screen change closes it.
- `content/build.js` and `import.js` handle `content/discovery/`; `content:check` prints the Discovery count.
- New environment switch `DISCOVERY_ENABLED` (default on). New npm script `discoveries`.
- New docs: [DISCOVERY_SYSTEM.md](DISCOVERY_SYSTEM.md) (architecture, algorithm, content rules, localization, integration guide for new games, levels, rounds, question types and subjects). Updated: API reference, database schema, architecture, game design, question engine, data sources, development guide, roadmap, `CLAUDE.md`, READMEs.
- **Public documentation 2.4.0** (draft, `docs-site/versions/v2.4.0/`): generated with `docs generate`, every flagged page reviewed against the code; new page **Discoveries** (`discoveries.md`, optional in `navigation.json`, so 2.3.0 is unchanged); updated Introduction, Game Overview (flow, glossary), Game Rules, Scoring, Levels, Game Features, FAQ, User Statistics, Privacy and Security (Discovery history, pictures from Wikimedia Commons, links outside the game), What's New. Not frozen: freeze with the deploy date.
- `docs-site/tools/test/docs.test.js`: fixtures now truncate their copy of the docs to the 2.3.0 baseline. They assumed 2.3.0 was the newest version and failed as soon as a real 2.4.0 existed.

### Database / API changes
- Migration `20261128000000_v2_4_discovery` (**purely additive**): `discovery_items`, `discovery_item_translations`, `discovery_views`, indexes (4 GIN), foreign keys, CHECKs (location valid or absent, images attributed and licensed, https URLs, verified ⇒ reviewed, code formats). No existing table changes.
- New endpoints: `POST /api/discoveries`, `POST /api/discoveries/:id/open`, `POST /api/internal/discovery-drafts`. No existing response changed (the answer response is asserted key-for-key in the tests).

### Tests
`cd backend && npm test`: **111 passing** (78 existing, unchanged, + 33 in `test/discovery.test.js`). `npm run content:check`: OK (59 Discovery items). Schema drift: `prisma migrate diff` from a PGlite database migrated with all migrations to `schema.prisma` is empty. Rollback SQL tested on PGlite. Browser check (Chromium via Playwright, 390×844 touch and 1280×860 desktop, local API on PGlite with seed content, Telegram stub with signed `initData`): **51/51**: a full Level 1 game and a full Level 2 game played through the UI. Checked: score after every round equals the server's (Discovery never changes points), the saved results match, one chip per item and one marker per map item, Discovery row below Next, the next round starts clean, chip and marker open the sheet, "Read more" goes through `Telegram.openLink`, Telegram Back / tap outside / Escape close the sheet, a marker tap isn't a country tap, wheel zoom works and a drag starting on a marker pans without opening, markers ~18×22 px with a ≥ 40 px touch target at every zoom on phone and desktop, image loads, broken image falls back to an icon, Discovery API failure leaves the game unchanged, no page errors. `cd docs-site && npm test`: 11 passing; `docs validate --strict`, `build`, `validate-dist`: OK. Docs browser check (390×844 and 1280×860): the Discoveries page and all its links and anchors resolve, 2.4.0 navigation lists it, 2.3.0 navigation doesn't, raw Markdown and AI index include it, no horizontal overflow, no page errors.

### Deployment
Manual: `pg_dump`, `npm run db:migrate:deploy` (safe while v2.3.0 runs), `npm run content:import`, then merge. Freeze the 2.4.0 documentation with the deploy date before merging. Steps: [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#v240-deployment-manual-steps-in-this-order).

### Fixes (deployment tooling, 2026-11-29; no player-visible change, no version bump)
- **`npm run db:status` / `db:migrate:deploy` failed on the server with `sh: prisma: command not found`.** Cause: `prisma` is a devDependency, and the live checkout is installed with `npm ci --omit=dev` (deploy.yml; the server's npm config also has `omit=dev`), so it never has the CLI. The documented temporary-clone workaround and `repair.sh` ran plain `npm ci`, which the same `omit=dev` config also strips.
- New `backend/db-tools/` (own `package.json` + lockfile, only `prisma@7.10.1` as a regular dependency) and `npm run db:tools:install`. The API's `node_modules` stays without the CLI.
- `backend/scripts/prisma.js`: the `db:*` scripts and `repair.sh` find the CLI in `node_modules` (development) or `db-tools/node_modules` (server), and require the pinned version. New script `npm run prisma -- <args>`.
- `prisma.config.js`: plain object instead of `defineConfig` from `prisma/config`, so it loads with the CLI from either place.
- `scripts/repair.sh`: no temporary clone; runs in the live (deployed) checkout and installs the toolkit if missing.
- `prisma/checks/health_check.sql`: expects the v2.4.0 migration (it reported "5 of 5" after 6 were applied) and reports Discovery content.
- New `test/tooling.test.js` (4 tests). `npm test`: 115 passing. Simulated production on PGlite (`npm_config_omit=dev`, `npm ci --omit=dev`): `db:status` gives the install hint; after `db:tools:install`, a v2.3.0 database shows 1 pending migration, `db:migrate:deploy` applies it, `content:import` loads 59 items; `repair.sh --yes` does the same end to end without a clone; the API's `node_modules` never contains `prisma`.

### Map layer architecture, phase 1 (2026-12-01; no player-visible change)
- **Layer registry** (`LAYERS` in `tools/telegram-template.html`): id, name, kind, source, zoom range, player toggle, interactivity per layer. The Levels 2–5 layer buttons and the map reset are built from it (previously hard-coded rivers/lakes).
- **Data providers** (`GeoData`): layers name a source; the `static` provider fetches same-origin JSON once per page load and shares it between maps. A new source (e.g. self-hosted tiles) is a new provider, not a game-code change.
- **`makeMap()`**: zoom-dependent visibility (`minZoom`/`maxZoom`; a highlighted answer is always drawn), `dropLayer()` (cleanup without losing data), `onFeature()` for future interactive layers. The last `showLayer` call now wins if an earlier one is still loading. Unknown layer ids still load from `layers/<id>.json`.
- **Cache safety**: `tools/build-app.js` stamps each layer URL with a content hash (`?v=`) and accepts `LAYER_BASE` (optional, build time). New test in `test/tooling.test.js`: `index.html` must carry the current hash of every `layers/*.json`.
- No database, API, scoring, round or Level 1 change. No new dependency, external service or runtime request. Docs: [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md#map-layers) (with a dated decision; OSM vector/terrain tiles deliberately not adopted, see the 2026-11-17 SVG decision), [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md), [ROADMAP.md](ROADMAP.md).
- Tests: `npm test` **116 passing**. Browser check (Chromium headless, 390×780, mocked API): the same script run against the previous and the new `index.html` gave identical results: Level 1 round (174 tappable countries, no layer buttons, no layers loaded), Level 2 rounds with a river highlight and reveal, lake layer from a question, Rivers/Lakes toggles on/off (data kept while hidden), reset; one request per layer file; no page errors. New-only checks: hidden below `minZoom`, shown above it, a highlight overrides the zoom range, `dropLayer` + re-show, invalid id rejected, duplicate loads share one request.

### Map Layers panel, phase 2 (2026-12-01)
- **One "Map Layers" button** (layers icon, top right of the map, Levels 2–5) replaces the separate Rivers and Lakes buttons; ⤢ stays next to it. It opens a compact panel: Rivers, Lakes (behaviour unchanged, off at start), and Terrain / Mountains, Roads, Regions, Cities as disabled "Soon" rows (registered in `LAYERS` with `source: null`; no data sources added). The button turns accent-coloured while any of the player's layers is on.
- Panel: the button toggles it; a tap outside, Escape or ⤢ closes it; toggling a layer keeps it open; several layers can be on; state is kept when reopened and across rounds; reset at the end of the game. A map tap that closes the panel is swallowed, so it can't answer a map question by accident. ARIA: `aria-expanded`, `role="menu"`, `menuitemcheckbox` with `aria-checked`.
- `showLayer(id, true)` rejects a layer without a source. No change to Level 1 (no panel), scoring, rounds, API or database.
- Tests: `npm test` **116 passing** (no backend change); `docs-site` tests 11 passing. Browser check (Chromium headless, 390×780 touch and 1280×860 desktop, mocked API): **51/51**: no control in Level 1; label and two buttons; open, close by button, outside tap, Escape and ⤢; six rows with the expected initial state; toggling keeps the panel open; Rivers + Lakes on together and drawn; "Soon" rows can't be switched on; panel stays inside the map; state kept on reopen and on the next round; answering by option with the panel open; reveal highlight; a map tap with the panel open only closes it, the next tap answers; reset removes the control and the player's layers; one request per layer file; no page errors. Screenshots reviewed.

### Map layers, phase 3: Terrain, Roads, Regions, Cities (2026-12-01)
- **Four new layers** in the Map Layers panel, from **Natural Earth** (public domain), built offline by the new `tools/build-geo-layers.js` (`npm run build-geo-layers`) into static files in `layers/`:
  - **Terrain / Mountains**: shaded relief (SR_50M) as transparent black/white palette PNGs that work on light and dark themes: one overview image plus 8×4 detail tiles loaded only for the visible area when the screen needs them; mountain peaks (632).
  - **Roads**: 1:10m highways and main roads, merged per zoom tier (4 tiers).
  - **Regions**: 1:10m first-level boundaries (dashed) and 2,497 region names.
  - **Cities**: 7,054 places (national capitals in red, first-level capitals larger dots).
- **Zoom tiers**: every feature appears from Natural Earth's own `min_zoom` (`min_label` for region names); the map's zoom is now measured in the same web-map unit (depends on screen width). Per-layer `minZoom`, `maxZoom`, `zoomOffset`, `labelOffset` in `LAYERS`. Phase 1's `minZoom`/`maxZoom` unit changed accordingly (rivers and lakes have no limits).
- **Names** of cities, regions and peaks: shown only after the round is answered (`map.layerNames()`, owner's decision), placed without overlaps, most important first, never under the map's controls, capped by screen area (12–60).
- Layers are drawn in a fixed order (terrain, regions, rivers, lakes, roads, cities) whatever order they load in. Points and lines keep a constant screen size (`vector-effect: non-scaling-stroke`). Names and terrain tiles are laid out once the view settles, not every frame.
- Map Layers panel: no "Soon" rows any more; credit line "Map data: Natural Earth".
- `tools/fetch-layers.js`: downloads the new sources and the shaded relief zip (extracted in plain Node); keeps files already downloaded. `tools/build-layers.js` (rivers, lakes) is unchanged; their files and feature ids are byte-identical.
- **Not used**, with reasons recorded in [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md#map-layers) and [GEOGRAPHIC_DATA_SOURCES.md](GEOGRAPHIC_DATA_SOURCES.md): OpenStreetMap, OpenTopoMap, Copernicus DEM (owner's decision, 2026-12-01). No runtime external requests, no API keys, no new dependency, no database or API change.
- Size: `layers/` +1.3 MB JSON (≈ 0.4 MB gzipped) and +2.5 MB PNG; nothing loads until a player turns a layer on.
- Tests: `npm test` **117 passing** (new: background layer files well-formed, in the map, every terrain tile present with the hash the page uses). Browser check (Chromium headless, 390×780 at 3× and 1280×860, mocked API): **31/31 on each**: every new layer alone (world and zoomed: drawn, more tiers when zoomed, no names before answering, hidden when switched off), all six together, river highlight and reveal unchanged, names after answering (cities, regions in the USA, peaks in the Alps) without overlaps (≥ 2 px apart in the dense USA view) and never under the controls, terrain detail tiles only for the visible area, names hidden again next round, player layers kept, Roads/Regions follow their `minZoom`, country tap through all layers answers, each layer file requested once, no page errors. Phase 2 panel checks: all pass except the three that asserted the four layers were "Soon" (no longer true). Screenshots reviewed (phone and desktop).

### Map layers, phase 4: performance, error handling, regression (2026-12-01)
- **Detail files on zoom**: roads, regions and cities are split into a base file (zoom tiers below 5) and a detail file loaded once, when the player first zooms in that far (`more` in the layer file; `tools/build-geo-layers.js`). Base sizes: cities 7 KB (was 210 KB), regions 213 KB (was 592 KB), roads 377 KB (was 464 KB), uncompressed.
- **Loading spinner** in the Map Layers panel while a layer loads (after 150 ms; `aria-busy`; static with reduced motion).
- **Failure back-off**: a detail file that fails is retried no sooner than 30 s later (never on every frame); the base layer stays.
- No change to scoring, rounds, Level 1, the API or the database. Rivers and lakes files unchanged.
- **Checks** (Chromium headless, 390×780 at 3× unless noted; mocked API; script kept outside the repo): **68/68**.
  - Functional: a full Level 1 game (10/10, results screen, no layer control, no layer requests); Levels 2–5 rounds with a river highlight + reveal, lakes requested by the question, map-multi selection (3 countries), map-single tap, a lake highlight + reveal; each new layer on and off alone without touching others; all six together; state kept after closing and reopening the panel; zoom ladder (zoom 0.6 → 5.9: cities 0 → 26 tiers, roads/regions from 3, terrain detail only when zoomed); drag pans without answering; wheel zooms.
  - Performance: no layer request on initial load; page load 1.2 s on Fast 3G and 4.6 s on Slow 3G (uncompressed, unchanged by the layers); time to show a layer on Slow 3G (uncompressed): cities 0.6 s (was 4.6), regions 4.7 s (was 12.3), lakes 1.9 s, terrain 1.4 s, roads 20 s (was 22; ≈ 3 s with gzip); 40 views + 20 toggles with all layers: 34 requests (9 JSON, 25 tiles), no duplicates; reload: nothing downloaded again (304 with ETag only, browser cache with `max-age`); memory after GC 1.2 MB → 4.1 MB with all six layers, +0.1 MB and +0 DOM nodes after 40 toggles and 60 view changes; animated zooms at 4× CPU slowdown: 16.7 ms frames (p95 16.8), no long tasks, same as with no layers.
  - Error handling: missing terrain tiles (layer and map keep working, taps still answer); layer file HTTP 500, network failure, corrupt JSON (message, row unticked, other layers unaffected, works on the next try); switched off while loading (stays off); a question's own layer unavailable (rounds still answered); detail file failing (base layer kept, 1 request in 40 views); Telegram's script and the API unreachable (Level 1 still plays). No page errors anywhere.
  - Regression: `npm test` 117 passing (layer guard now also checks the detail files); phase 3 checks 31/31 on phone and desktop; phase 2 panel checks pass except those asserting the four layers were "Soon".

### Fix: deploy permission error (2026-12-01; no player-visible change)
- **Symptom:** the deploy failed with `rm: cannot remove 'node_modules/.cache/jiti': Permission denied` and left the API stopped.
- **Cause:** the Prisma CLI loads `prisma.config.js` through `jiti`, which caches into the nearest `node_modules/.cache/jiti`. The CLI runs from `backend/`, so the cache went into the API's own `node_modules`; run as root (`repair.sh` allowed root, or `sudo npm run db:*`), it was root-owned, and the deploy user's `rm -rf node_modules` failed after the service had already been stopped. The API (`geogame` user) never loads `jiti`; it isn't a production dependency.
- `backend/scripts/prisma.js`: runs the CLI with `JITI_FS_CACHE=false` (verified: the CLI run directly creates `node_modules/.cache/jiti`, through the wrapper it doesn't).
- `backend/scripts/repair.sh`: refuses to run as root on a checkout root doesn't own, and prints the `sudo -u <owner>` command.
- `.github/workflows/deploy.yml`: export, `npm ci --omit=dev` and checks in a staging directory **before** stopping the API; then stop, `git reset`, swap `node_modules` by renaming (no in-place delete), start, health check. Any failure after the stop rolls back to the previous commit and `node_modules` and restarts the API (the job still fails). Foreign-owned files produce a warning with a one-time cleanup command instead of failing. `sudo` stays limited to `systemctl`/`journalctl` (same sudoers line); no `chmod 777`; `.env`, logs, uploads and the database are never touched.
- `.gitignore`: the staging and replaced-dependency directories.
- Tests: `npm test` **120 passing** (new: wrapper disables the jiti cache; `repair.sh` root guard; `deploy.yml` installs and checks before the stop, swaps and rolls back, no in-place `rm -rf node_modules`, no `chmod 777`, no `git clean`, `sudo` only for systemctl/journalctl). Local simulation of the deploy script (real git, `npm ci --omit=dev` and load checks; stubbed systemctl, sudo and health check): with a non-deletable `node_modules/.cache/jiti` (the original error, reproduced) the deploy succeeds and reports the leftover; a second run succeeds; a failing `npm ci` never stops the API and leaves the old commit; a failing health check rolls back to the previous commit and `node_modules` and the API runs again. **Not verified on the server**: needs the one-time cleanup and a deploy (see DEVELOPMENT_GUIDE, Troubleshooting).

### Known issues
- English only (the data model and fallback for other languages are ready).
- Rivers and other line/area objects are shown as cards; highlighting their geometry from a Discovery is not implemented.
- The Web Game (`web/index.html`) is not integrated.
- Images are loaded from Wikimedia's servers when a sheet opens.
- The seed items were written with AI assistance from verified facts: a human spot-check is recommended before import to production.
- Not yet checked on physical iOS/Android devices or inside the real Telegram client.
- Map layers: names are English (Natural Earth); the closest terrain detail is soft; Natural Earth roads are generalized; the most detailed tiers (zoom 7–8) appear only on large screens. Not yet checked in Safari/WebKit (Telegram on iOS).

## [Unreleased] – Public documentation platform (app version stays 2.3.0)

Documentation, tooling and deploy integration only. No change to the game, the API, the database, scoring or content, so the app version is not bumped ([VERSIONING.md](VERSIONING.md)).

### New features
- **Public documentation website** (`docs-site/`, to be served at `https://docs.geoaigames.joocha.com/`): static HTML generated from Markdown, responsive, light/dark, sidebar and mobile menu, search, version selector, breadcrumbs, last-updated dates, previous/next links, changelog. No dependencies.
- **Documentation for version 2.3.0** (initial documentation release), verified against the code: overview, rules, scoring (with worked examples), levels, features, FAQ, statistics, privacy and security, What's New.
- **Versioning:** `docs-site/versions.json` (draft/final, SHA-256 checksum per final version, so published versions are immutable); stable URLs `/versions/vX.Y.Z/`, `/latest/` = deployed version.
- **AI knowledge base:** raw Markdown per section, `/data/docs-index.json`, `/data/versions.json`, `/latest/all.md`, `/llms.txt`.
- **Release generator** (`docs generate`): finds the previous release commit from `backend/package.json`, collects evidence (changed files by area → affected pages, scoring constants, Level 1 points, rounds, API routes, stored Telegram fields, question counts per level, migrations, commits, release notes, developer changelog), creates the draft version with REVIEW markers and an evidence report. It does not write feature descriptions itself.
- **Validation** (`docs validate`, `validate-dist`): required sections, What's New last with its five categories in order, semver, manifest, front matter, links and anchors, UTF-8, checksums of final versions, release readiness of the deployed version, preservation of previously published versions, secrets, infrastructure details, personal data, and claims about features that don't exist.
- **Atomic publication** (`docs publish` via `docs-site/tools/publish.sh`): validate → build into staging → validate the build → atomic symlink switch → health check (filesystem, optional public URL) → rollback on failure; lock, log, publication record, pruning.

### Changes
- `deploy.yml`: new step 8 publishes the documentation after the API health check. Opt-in (skipped until `/home/projects/geoaigames-docs` exists). On failure the previous docs stay online and the job fails; the API is not affected. Optional repository variable `DOCS_HEALTH_URL`.
- New workflow `.github/workflows/docs.yml` (validation only, never deploys): tool tests, source validation, release check for the app version, build and build validation, on pull requests and pushes to `main`.
- `CLAUDE.md`: permanent rule "Documentation is a mandatory part of every release".
- New developer docs: `docs/README.md`, `DOCUMENTATION_GUIDELINES.md`, `VERSIONING.md`, `RELEASE_PROCESS.md`, `AI_KNOWLEDGE_BASE.md`.
- `.gitignore`: `docs-site/dist/`.

### Database / API changes
None.

### Tests
`cd docs-site && npm test`: 11 passing (renderer; real sources pass strict validation; 12 failure cases caught; immutability; release checks; release build; generator → review → freeze → build on a real git repository; atomic publish, a failed publish keeps the previous build, a failed public health check rolls back). Generator dry run on a clone of this repository: finds dc02063 as the last 2.2.0 commit; the real 2.2.0 → 2.3.0 range flags game-features, game-rules and faq (the Mini App template). `publish.sh` run locally the way the deploy runs it: skipped when not set up, then published, three republishes in a row. Browser check (Chrome via Playwright, 1280×860 and 390×844 touch, dark mode): 19/19, covering extensionless URLs, no horizontal overflow, mobile menu, search and navigation from results, version selector, breadcrumbs, last-updated dates, every internal link and anchor, raw Markdown, docs index, no page errors. `cd backend && npm test`: 78 passing (unchanged).

### Deployment
Manual one-time setup (DNS, certificate, directory, Nginx): [RELEASE_PROCESS.md](RELEASE_PROCESS.md#first-deployment-one-time-administrator). Until then the deploy skips documentation publishing.

### Known issues
- `docs.geoaigames.joocha.com` has no DNS record yet, and the current certificate doesn't cover it.
- The game's Nginx root is the repository checkout, so `/.git/`, `/docs/`, `/docs-site/` and `/CLAUDE.md` are reachable at `geoaigames.joocha.com`. The repository is public on GitHub, so no source is secret, but the `.git` directory should be denied: `location ~ /\.(?!well-known) { deny all; }` in the game's server block.

## [2.3.0] – 2026-11-18 (deployed; the live index.html matched this commit on 2026-11-19)

Pinch-to-zoom in Level 1. Client only: no backend, schema, API or scoring change.

### New features
- **Level 1 pinch-to-zoom** on touch screens (iOS and Android). Two fingers zoom around their midpoint and pan as they move. One finger still only taps, a pinch never counts as a tap, and each new round starts from its own fitted view. On desktop, mouse clicks work as before; wheel and drag don't zoom or pan Level 1, also as before.

### Changes
- `makeMap().setInteractive` accepts `"pinch"` (two-finger touch only) as well as `true` / `false`.
- All levels: pinch now keeps the map point under the fingers fixed and follows a two-finger pan. Before, it zoomed around the starting midpoint only. The view's centre is clamped to the map, so dragging or pinching can't push the map out of sight. Redraws happen at most once per frame. iOS `gesturestart` is cancelled while gestures are on.
- Design decision recorded in [GAME_DESIGN.md](GAME_DESIGN.md#map-interactions-) (Level 1 no longer has a fixed zoom).

### Database / API changes
None.

### Tests
`npm test`: 78 passing. Browser check in Chromium (Playwright, 390×844 touch emulation with CDP multi-touch; 1200×800 desktop), 23/23: one-finger drag doesn't move the map or answer; a 4× pinch gives exactly 4× zoom with the focal point fixed (< 0.5 units); two-finger pan follows the fingers; releasing a pinch doesn't answer; the zoom-out cap and centre clamp hold when dragged far off-screen; a one-finger tap on the right country still scores; the next round resets the view; desktop wheel/drag leave Level 1 unchanged and a click still answers; full mode (levels 2–5) still wheel-zooms and is clamped; no page errors. Not yet checked on physical iOS/Android devices.

### Deployment
Push `index.html` (rebuilt). No restart-sensitive change, no migration, no content import.

### Known issues
- Level 1 has no one-finger pan when zoomed in (by design, to keep one finger as a tap). Use two fingers to move.

## [2.2.0] – 2026-11-18 (prepared; not yet imported)

Hydro Explorer content batch 2. Content only: no code, schema or API change.

### New features
- **88 new Hydro questions** (`backend/content/questions/level-2-hydro-2.json`). Hydro goes from 22 to **110** verified questions, so repeats become rare. Coverage: oceans (19, including currents and trench depths), lakes (19), rivers (19), straits (15), waterfalls (7), seas (6), canals (3). All 7 question types are used; difficulty 1/2/3 = 18/51/19.
- Currents and depths are filed under the existing `oceans` / `lakes` / `rivers` categories. A dedicated "Currents" chip on the intro screen would need a `game_levels.categories` change (SQL or migration).

### Knowledge base
- New verified objects: `congo_river`, `ganges`, `niger_river`, `lake_ladoga` (map geometry from the existing Natural Earth layers).
- New relations: `lake_chad.shared_by` (Nigeria, Niger, Chad, Cameroon), `lake_malawi.shared_by` (Malawi, Mozambique, Tanzania), `ganges.flows_through` (India, Bangladesh).
- Verification method and source disagreements: [GEOGRAPHIC_DATA_SOURCES.md](GEOGRAPHIC_DATA_SOURCES.md#verification).

### Tooling
- `backend/prisma/checks/health_check.sql`: read-only production health report (migrations, columns, triggers, level rules, scoring rules, questions per level, knowledge objects, player info), each failure naming its fix. Tested on PGlite in four states: healthy, no content, still on v2.0, and empty.
- `backend/scripts/repair.sh`: backup, then migrations from a clone of the deployed commit (API stopped only when migrations are pending), then content import, restart and a second health check. `--check` runs the health check only. Prisma status parsing was tested against real `prisma migrate status/deploy` output. `--baseline` handles databases whose migrations were applied by hand (no `_prisma_migrations`; `migrate deploy` refuses with P3005). It records them as applied only after Prisma's drift check passes and all other checks are OK. End-to-end test on PostgreSQL 17.12 (Docker) in the production state (raw-SQL migrations, no history): `--check` reports it, a plain run refuses with instructions, `--baseline` records 5 migrations and ends HEALTHY with a backup, and a second run is a no-op.
- Found on production (2026-11-18): migrations had been applied with `psql`, so Prisma's history was missing. Fix: `repair.sh --baseline`.
- Found during this release: production had never had `npm run content:import` run, so levels 2–5 couldn't start (`409 no_questions`). Fixed on the server on 2026-11-18 (168 questions imported).

### Database / API changes
None. The questions reach the database through `npm run content:import`.

### Tests
`npm test`: 78 passing. `npm run content:check`: OK (95 objects, 139 relations, 168 questions; hydro 110). All 24 new map-highlight questions resolve to a map feature or point.

### Deployment
After review: on the server, from a temporary clone of `main`, `npm run content:import` (idempotent; inserts 88 questions and 4 objects, changes nothing else). No restart, no migration.

### Known issues
- AI-assisted content: a human spot-check is recommended before importing to production.

## [2.1.0] – 2026-11-18 (prepared; not yet deployed)

Recalibrated scoring and score-threshold progression. Requires a manual migration with the API stopped.

### New features
- **Lifetime score unlocking:** Level 2 at 1,000, Level 3 at 3,000, Level 4 at 6,000, Level 5 at 10,000 points (Level 6 at 15,000, documented for when it exists). Checked after every completed game in the same transaction; new unlock rule type `total_score`.
- **Player level** stored in `user_profiles.level` (highest contiguous unlocked level). Persistent across devices, never lowered (trigger), raised at login, on `/levels` and after every game.
- **Name line** on the home screen: `Ana (Score: 1,095 | Level: 2)`, refreshed after every game.
- Locked cards show threshold progress (`🔒 1,095 / 3,000 points` and a bar). The rule text on intro screens comes from the server rules.

### Modified functionality
- **Points ÷10:** Level 1 Easy `10 + min(5, streak − 1)` (max 135, was 1,350). Levels 2–5: base points ×0.1 (`pointScale`), streak bonus up to 5.
- **Level 1 Hard = 2× Easy:** `20 + min(10, 2 × (streak − 1))`, max 270. The requested "920 → 460" referred to a maximum that never existed (Hard's maximum was 1,350, the same as Easy). The owner chose 2× Normal.
- Level multipliers unchanged (×1–×5, ×N), applied after the base score, for the level the game is played in.
- Results recorded before v2.1.0 are **counted ÷10** in totals and bests (never rewritten).
- Level 1 results are validated against the rules **snapshotted** at session start (before: the mode's current rules), so a rule change never rejects a running game.
- Unlocks granted earlier by the completion rule stay.
- Device bests moved to `best2_easy`/`best2_hard` (old values ÷10).

### Database changes
- Migration `20261118000000_v2_1_score_progression`: `user_profiles.level INTEGER NOT NULL DEFAULT 1` (CHECK ≥ 1, trigger `user_profiles_level_never_decreases`), `game_results.scoring_version SMALLINT NULL` (CHECK ≥ 1). Catalog updates: `game_modes.config.scoring` of Telegram easy/hard and the four engine modes; `game_levels.unlock_rule` of levels 2–5 (only rows still holding the seeded v2.0.0 values).
- No player row updated; historical results byte-identical (tested from v1 and from v2.0.0).

### API changes (additive)
- `player.progress {totalScore, gamesPlayed, level}` in `POST /auth/telegram` and `GET /me`; `player` in `GET /levels` and `POST /sessions/:id/complete`.
- `GET /levels`: `modes[].points`, `unlockProgress`. `POST /sessions`: `session.scoring.points`; question `basePoints` on the session scale (10).
- `complete`: `result.scoringVersion`; outbox `game_result.recorded` payload gains `scoringVersion`.
- `GET /me/stats`: `totals.totalScore` (current scale), `totals.level`. `totalPoints` stays as the raw sum.
- Point values in responses are 10× smaller; mode bests are reported on the current scale.

### Bug fixes
- None found (no defects in the audited v2.0.0 code).

### Tests
`npm test`: **78 passing** (13 API, 21 scoring/validation unit, 12 content, 32 levels end to end). New: Easy = original ÷10, Hard = 2× Easy, legacy snapshots, normalization, thresholds at exactly 1,000 / 3,000 (unit and end to end), 6,000 and 10,000 end to end, new player at Level 1, repeated submissions add nothing, per-user aggregation and isolation, level never lowered (trigger and deleted results), out-of-order admin grant, upgrade from v2.0 (unlocks kept, open session finished on old rules, counted ÷10). `npm run content:check` OK. Browser check: headless Chromium, stubbed Telegram SDK, local API on PGlite. Name line, threshold progress, a perfect Easy game (+10 … +15 = 135), Level 2 unlocking at 1,095, `user_profiles.level` = 2, device best 1,110 → 111, no page errors.

### Deployment
Manual migration **with the API stopped**, then merge immediately: see [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#v210-deployment-manual-steps-in-this-order). No content import.

### Known issues
- Players who reach Level 2 only through history from before v2.1.0 need 10× more play than before (by design of the ÷10 normalization).
- A Mini App page loaded before the deploy submits old-scale scores and gets "Couldn't save this game" once.
- `totalPoints` in `/me/stats` mixes scales for players with older results; use `totalScore`.
- Level 1 score is still validated (bounds), not computed, by the server.

## [2.0.0] – 2026-11-17 (prepared; not yet deployed)

The five-level GeoAIGames platform. Atlas Quest becomes Level 1. All v1 API shapes still work; the major version marks the new product structure and the required manual migration.

### New features
- **Level Selection** home screen with five level cards (number, icon, name, description, multiplier, best, progress, lock state and hint, Play), plus intro screens (categories, rules, rounds, best).
- **Levels 2–5** (Hydro, Earth, Resource, Master Explorer) served by a new backend **question engine**: 9 question types, 4 answer modes (options, map tap, map multi-select, matching), partial scoring, explanations with sources, avoidance of recently seen questions, configurable session length (backend).
- **Server-side multipliers** ×1–×5, applied after the base score; multiplier and rules snapshotted per session.
- **Progression**: configurable unlock and completion rules in `game_levels`, sticky unlocks, administrator unlock (`npm run admin:unlock`), `403 level_locked`.
- **Interactive map**: pan and pinch-zoom, lazily loaded Natural Earth river and lake layers with toggles, markers, highlighted features, multi-select, reveal with labels.
- **Geographic knowledge base** with provenance and verification status; **content pipeline** (`content:check`, `content:import`); verified sample content: 91 objects, 129 relations, 42 links, 35 USGS statistics, 80 questions (22/20/20/18).
- **Statistics** endpoint (`GET /api/me/stats`): totals, accuracy, average response time, per level, per category.
- **n8n / AI**: internal API for verified facts and AI question drafts (`in_review` only), plus a review CLI (`npm run questions`).
- **Documentation system**: `docs/` (11 documents) and `CLAUDE.md`.
- Build tooling: `tools/build-app.js` (reproducible `index.html`), `tools/fetch-layers.js`, `tools/build-layers.js`.

### Modified functionality
- Atlas Quest gameplay is unchanged. Its start screen is now the Level 1 intro; "Menu" and the Telegram back button lead to Level Selection; the result screen announces newly unlocked levels.
- `POST /api/sessions/:id/complete` for Level 1 treats `score` as the base score and stores `score = base × 1`.
- Outbox payload `game_result.recorded` gains `level`, `baseScore`, `scoreMultiplier`; new event `level.unlocked`.
- Page title: "GeoAIGames · Atlas Quest".

### Database changes
- Migration `20261117000000_v2_levels_question_engine` (additive): tables `game_levels`, `user_level_unlocks`, `game_answers`, `question_bank`, `data_sources`, `countries`, `geo_objects`, `geo_object_countries`, `geo_object_links`, `country_resource_stats`; nullable columns `game_modes.level_id`, `game_sessions.{level_id, score_multiplier, scoring_rules, rounds_planned}`, `game_results.{base_score, score_multiplier}`; CHECKs; triggers `game_answers_answer_once`, `game_sessions_scoring_is_final`.
- Migration `20261117000100_seed_levels`: five levels; Telegram easy/hard → Level 1; game `explorer_levels` with four modes.
- No existing row is modified except `game_modes.level_id` of the two Telegram catalog rows. Historical results are untouched (tested).

### API changes
New: `GET /levels`, `GET /me/stats`, `POST /sessions/:id/answers`, `GET /internal/geo-objects/:code`, `POST /internal/question-drafts`. Extended (additive): `POST /sessions` (accepts `{level, mode?, rounds?}`; returns `level`, `scoring`, and `questions` for engine levels), `POST /sessions/:id/complete` (returns `baseScore`, `scoreMultiplier`, `level`, `unlocked`). New env var `INTERNAL_API_TOKEN` (optional).

### Bug fixes
None (no v1 defects found during the audit).

### Tests
`npm test`: **63 tests passing** (13 v1 API, 15 scoring/validation unit, 12 content, 23 end-to-end levels; one v1 assertion was narrowed to `game_result.recorded` because finishing Level 1 now also emits `level.unlocked`). Browser check: full Level 1 and Level 2 games played through the UI in headless Chromium with a stubbed Telegram SDK; no page errors; scores 1350 (×1) and 2700 (×2) recorded.

### Deployment
Manual migration and content import **before** merging to `main`: see [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#v200-deployment-manual-steps-in-this-order).

### Known issues
- Seed questions were written with AI assistance from verified facts; a human spot-check is recommended.
- No statistics screen in the UI yet; no session-length choice in the UI.
- Natural gas and coal statistics, mountain roads and megacities have no content yet ("soon" on the intro screen).
- Level 1 score is validated, not computed, by the server.

## [1.4.8] – 2026-11-16
- Express 5 `listen` callback: don't log "listening" when binding fails; the `error` handler reports it (`backend/src/server.js`).

## [1.4.7] – 2026-11-16
- Deploy workflow: fail (instead of succeeding silently) when the systemd service isn't installed, and refuse to start when another process already answers on the health URL.

## [1.4.6] – 2026-11-15
- Telegram sign-in hardening: `init_data_expired` vs `invalid_init_data`, `TELEGRAM_AUTH_MAX_AGE`, sign-in gate states in the Mini App, more API tests.

## [1.4.5] – 2026-11-14
- Deploy workflow rewritten: stop → update → clean install → load check → start → health check; README updates.

## [1.4.4] – 2026-11-14
- Telegram login, player profiles, game sessions and results in the API; the Mini App records games on the server; end-to-end API test on PGlite.

## [1.4.1 – 1.4.3] – 2026-11-12/13
- `.gitignore` and deploy workflow fixes (Nginx control commands).

## [1.4] – 2026-11-12
- PostgreSQL schema with Prisma migrations (`init`, `seed_game_catalog`), database documentation, GitHub Actions deploy workflow registered.

## [1.3] – 2026-11-10
- Backend API skeleton (Express on 127.0.0.1:3020, health check, config), systemd example, deploy workflow over SSH.

## [1.1] – 2026-11-03
- `.gitignore`.

## [1.0] – 2026-11-03
- First tagged release: Atlas Quest Telegram Mini App and Web Game on GitHub Pages, deploy workflow.
