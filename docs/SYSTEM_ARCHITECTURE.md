# System architecture

## Overview

```mermaid
flowchart LR
  TG[Telegram client] -->|opens Mini App| NGX
  BR[Browser] --> NGX
  subgraph Server
    NGX[Nginx] -->|/ static| STATIC[index.html + layers/*.json + web/]
    NGX -->|/api/| API[Node.js Express API<br/>127.0.0.1:3020, systemd]
    API -->|pg, plain SQL| PG[(PostgreSQL)]
  end
  CONTENT[backend/content/*.json<br/>reviewed facts + questions] -->|npm run content:import| PG
  PG -->|outbox_events| DISPATCH[outbox dispatcher<br/>planned]
  DISPATCH -->|webhooks| N8N[n8n]
  N8N -->|/api/internal/* bearer token| API
  N8N -.->|prompts with verified facts| LLM[AI model]
```

## Frontend

| Part | Where | Notes |
|---|---|---|
| Telegram Mini App | `index.html` (generated) | Single file, no framework, no build step at runtime. Source: `tools/telegram-template.html`; build: `cd tools && npm run build-app`, which embeds the country map (Natural Earth 1:110m via `world-atlas`) and writes `backend/content/map-countries.json`. |
| Map layers | `layers/rivers.json`, `layers/lakes.json` | Natural Earth 1:50m, projected to map coordinates by `tools/build-layers.js`. Loaded with `fetch` only when a question or the player needs them. They contain no names, so a highlighted river can't be looked up in the file. |
| Web Game | `web/index.html` | The older five-expedition browser game; local storage only, unchanged in v2. |

Screens in `index.html`: `sAuth` (sign-in gate), `sHome` (Level Selection), `sStart` (Level 1 intro, the original start screen), `sIntro` (levels 2–5 intro), `sGame` (shared game screen), `sResult`.

### Map rendering

An SVG with an equirectangular projection, 1000 units wide: `x = (lon + 180) × 1000/360`, `y = (90 − lat) × 1000/360`. The same formula is used by `tools/build-map.js`, `tools/build-layers.js` and `backend/src/engine/geo.js`, so server-side focus boxes and markers line up with the client map. `makeMap()` provides `view/fit/world`, `paint/unpaint/label/labelAt/marker`, `showLayer/feature` and `setInteractive(mode)`: `true` gives drag, pinch and wheel (levels 2–5); `"pinch"` gives two-finger touch pinch/pan only (Level 1, so one finger still taps); `false` turns gestures off. All of it runs on pointer events, and a gesture never counts as a tap. Pinch keeps the map point under the fingers' midpoint fixed. The view's centre is clamped to the map, and redraws are coalesced to one per animation frame.

### Map layers

Map layers (rivers, lakes, terrain, roads, regions, cities) are split into three parts in the template, so a layer can be added, restyled or moved to another data source without touching game code:

| Part | What it holds |
|---|---|
| `LAYERS` (registry) | One entry per layer: `id` (the key), `name`, `kind` (`line`/`area`/`point`/`raster`), `source` (`{provider, …}`, or `null` for a planned layer without data: listed as "Soon", `showLayer` refuses to show it), `z` (drawing order), optional `minZoom`/`maxZoom` (whole layer), `zoomOffset` (shifts every feature threshold of the layer), `labelOffset` (shifts name thresholds only), `toggle` (listed in the Map Layers panel in Levels 2–5), `interactive` (taps reach `map.onFeature()`). Styles stay in CSS (`.L-<id>`). |
| `GeoData` (providers) | Turns a `source` into the layer's data: features `[{i, d, b}]` (rivers, lakes) or `{lines, points, labels, raster}` (background layers, format in `tools/build-geo-layers.js`); `asset()` gives the URL of a file the data refers to (raster tiles). Today one provider, `static`: same-origin files at `LAYER_BASE + path + "?v=<content hash>"`. One request per source per page load, shared by every map; failed requests are retried on next use. |
| `makeMap()` (rendering) | `showLayer(id, on, {user})`, `layerOn`, `layerNames(on)`, `feature(id, featureId, cls)`, `dropLayer(id)` (cleanup: removes the elements and names, keeps state and data), `onFeature(fn)`. A layer is drawn when it is wanted (by the question or the player) **and** the zoom is in its range; a layer with a highlighted answer is always drawn. Inside a layer, each tier of features appears from its own threshold. |

**Zoom unit** (since 2026-12-01, see the decision below): web-map zoom, `log2(map width in screen px / 256)`, the same unit as Natural Earth's `min_zoom`. It depends on the screen: a 390 px phone shows about 0.6 (whole world) to 6.4 (closest); a 1280 px desktop about 2.3 to 8.1. Layer data carries each feature's threshold `t` (Natural Earth `min_zoom`, or `min_label` for region names); a feature is drawn from `t + zoomOffset`, a name from `t + zoomOffset + labelOffset`.

| Layer | Data (Natural Earth) | Shown from (zoom) | Names |
|---|---|---|---|
| Terrain / Mountains | Shaded relief 1:50m (overview image + 8×4 detail tiles), mountain peaks (1:10m) | relief always; detail tiles once the screen needs more than the overview's resolution (≥ 1.5× its pixels per map unit, device pixel ratio capped at 2), only for the visible tiles; peaks from `min_zoom − 1` (about 4–6) | peak names |
| Roads | 1:10m roads: highways, secondary and other main roads (`min_zoom` ≤ 6; "Unknown", tracks and ferries left out) | layer from 3; highways about 3–4, other main roads 5–6 | none |
| Regions | 1:10m first-level boundaries (`MIN_ZOOM` ≤ 7) and names (`min_label` ≤ 8) | layer from 3; boundaries by `MIN_ZOOM` | region names by `min_label` |
| Cities | 1:10m populated places (capitals, first-level capitals, populated places, `min_zoom` ≤ 8) | capitals and large cities about 2–5, smaller places 6–8 | city names |

The brief's suggested ranges (1–3 major features, 4–5 mountains and cities, 6–7 regions, major roads, larger cities, 8–9 smaller cities, local roads, 10+ detail) map onto this unit directly; the map can't zoom past about 6.4 on phones and 8.1 on desktops, so the 8+ tiers appear on large screens only and nothing beyond 9 exists.

**Names** (cities, regions, peaks) are drawn only while `layerNames(true)`: the game turns it off when a round starts and on after the answer is revealed, so a background layer can't give an answer away. They are placed after the view settles (90 ms), most important first (cities by threshold and capital status, then peaks, then regions), never overlapping each other or the map's controls, at most `W×H/7000` (12–60) per view.

Rules:
- Hiding a layer only hides its `<g>`. Loaded data, feature ids, highlights, answers and scores never depend on visibility.
- Layer ids are an API contract: the backend sends them in `question.map.layers`, `object.layer` and the reveal's `shape.layer` (from `geo_objects.geometry_layer`). Never rename one. A layer id the page doesn't know (a newer question on an older cached page) is loaded as before, from `layers/<id>.json` with no zoom limits.
- Adding a layer: build its file into `layers/` (`tools/build-layers.js` for game objects with ids, `tools/build-geo-layers.js` for background layers), add a `LAYERS` entry and a CSS rule, then `npm run build-app`. Game code and the panel don't change.
- The **Map Layers panel** (`mapButtons()`, `layerMenu()`, `layerMenuSync()`) lists every `toggle` layer (layers with `source: null` would appear as "Soon", disabled; none today) and credits the map data. It only switches the player's own state (`showLayer(id, on, {user})`); question layers and highlights are separate.
- **Detail files** (low bandwidth): roads, regions and cities are split into `<id>.json` (tiers below zoom 5) and `<id>-detail.json` (5 and up), named in the main file's `more: [{from, path}]`. The detail file loads once, half a zoom level before it is needed; if it fails, the base layer stays and the next try waits at least 30 s. Cities start at 7 KB instead of 210 KB, regions at 213 KB instead of 592 KB, roads at 377 KB instead of 464 KB (uncompressed).
- While a layer loads (after 150 ms), its panel row shows a spinner instead of the tick (`aria-busy`). A failed layer shows "Couldn't load the map layer", is unticked, and can be tried again; other layers and the game are unaffected.
- Background layers (terrain, roads, regions, cities) carry no feature ids and are never referenced by questions or content; game-round data stays independent of them.
- Adding a provider (e.g. a self-hosted tile server): add it to `GeoData.providers` with the same contract (`load`, `asset`) and point the layer's `source` at it. Terrain detail tiles are already loaded per visible area; a provider that fetches *vector data* per viewport would also need `makeMap()` to request data on view changes, which isn't built (the vector layers are single static files). Keys and endpoints come from build-time environment variables, never from the template.

**Decision (2026-12-01): map layers as registry + providers, still on SVG.** Previous: `showLayer(name)` fetched `layers/<name>.json` directly; the game hard-coded the rivers/lakes buttons and reset list; layer files had no cache version. New: the `LAYERS` registry, `GeoData` providers and zoom-dependent visibility above; buttons and reset come from the registry; `build-app` stamps each layer URL with a content hash and can point layers at another base (`LAYER_BASE`). Reason: prepare for more layers without coupling them to game code, and never serve a stale layer against re-imported feature ids. The brief for this change preferred OSM vector tiles and terrain tiles; that would mean MapLibre, which the 2026-11-17 decision below defers, so tiles are **not** adopted, only made possible by the provider contract. Implication: none for the database or API; behaviour is unchanged (checked side by side in a browser against v2.4.0's page).

**Decision (2026-12-01): background layers from Natural Earth, not OpenStreetMap, OpenTopoMap or Copernicus DEM; names only after answering.** Previous: no terrain, roads, regions or cities (listed as "Soon"). New: four layers built offline from Natural Earth (public domain, already our source for countries, rivers and lakes) into static files, with Natural Earth's own zoom thresholds; names hidden until the round is answered. Reason: the brief preferred OSM (roads, cities, boundaries), OpenTopoMap (topographic tiles) and Copernicus DEM (elevation). OpenTopoMap and OSM tiles are Web Mercator raster tiles, which can't be overlaid on the equirectangular SVG map without MapLibre (see the decision below), and public tile servers aren't for app-scale traffic; OSM extracts and Copernicus DEM need heavy offline GIS processing (osmium, GDAL, very large downloads) and carry ODbL share-alike / attribution obligations, for detail the map can't zoom far enough to show. Natural Earth fits the projection and the zoom range, needs no runtime service or key, and is built by plain Node with no new dependency. Chosen by the owner on 2026-12-01, as was showing names only after answering (city or region names could otherwise reveal answers). Implication: no database or API change; `layers/` grows by about 1.3 MB of JSON and 2.5 MB of PNG tiles, loaded only when a player turns a layer on. **Also changed:** layer `minZoom`/`maxZoom` are now in web-map zoom units (they were `1000 / visible width` in phase 1); rivers and lakes have no limits, so nothing changes for them.

**Decision (2026-11-17): keep SVG, don't adopt MapLibre GL JS yet.** MapLibre would add ~200 KB of JS plus a tile or style source, WebGL requirements inside Telegram's webview, and a rewrite of Level 1's map. The SVG map already supports everything the five levels need: country tapping, line and area layers, markers, pan and zoom, highlights. Revisit when we need vector tiles, many thousands of features, or roads at street scale.

## Backend

```
backend/src/
  server.js            HTTP server, graceful shutdown
  app.js               routes under /api, guards (DB, login config, player token, internal token)
  config.js            environment
  db.js                pg pool + withTransaction
  auth/                Telegram initData verification, signed API tokens
  services/
    players.js         Telegram login/registration, profile, personal bests
    sessions.js        start / answer / complete / abandon (both game kinds)
    levels.js          levels overview, unlock rules, completion, sticky unlocks
    progression.js     lifetime score (old scale ÷10), user_profiles.level sync
    stats.js           player statistics
    discovery.js       Discovery for every game: round context, candidates, history (v2.4.0)
    internal.js        n8n: verified facts, AI question and Discovery drafts
  engine/              pure logic, unit-tested, no I/O
    question-types.js  the 9 types and 4 answer modes
    evaluate.js        deterministic answer validation, partial scoring
    scoring.js         base points, streak bonus, multiplier, totals, snapshot
    present.js         public question view (no answers) and reveal
    discovery.js       Discovery relevance, selection, presentation, localization fallback (v2.4.0)
    geo.js             map projection
  content/
    build.js           loads + validates backend/content/, derives answers from facts
    import.js          idempotent transactional import into PostgreSQL
backend/scripts/       content.js (check/import), questions.js and discoveries.js (review), admin-unlock.js
```

### Two kinds of game session

```mermaid
sequenceDiagram
  participant C as Mini App
  participant A as API
  participant D as PostgreSQL
  Note over C,D: Level 1 (client-run)
  C->>A: POST /sessions {game, mode}
  A->>D: check unlock, snapshot ×1, insert session
  C->>C: play 10 rounds locally
  C->>A: POST /sessions/:id/complete {score, correctCount, bestStreak}
  A->>D: validate base score against mode rules, ×multiplier, insert result + outbox, update unlocks
  Note over C,D: Levels 2-5 (question engine)
  C->>A: POST /sessions {level}
  A->>D: check unlock, pick verified questions (avoid recent), snapshot ×N, insert session + game_answers
  A-->>C: questions without answers
  loop each round, in order, once
    C->>A: POST /sessions/:id/answers {round, answer}
    A->>D: evaluate, score (base, streak, ×N), store
    A-->>C: points + correct answer + explanation + source
  end
  C->>A: POST /sessions/:id/complete
  A->>D: totals from game_answers, insert result + outbox, update unlocks
```

### Discovery (v2.4.0)

After each answered round, every game calls one shared client module (`Discovery.show`) and one endpoint (`POST /api/discoveries`). The backend works out what the round was about (from the answered question for Levels 2–5, from the client's context for Level 1), picks up to five related, verified items the player hasn't seen recently, and records what was shown. Items with a real location become markers on the map, the others cards. It is a separate request after the reveal, so answering and scoring are untouched and a failure only means no Discoveries. Details: [DISCOVERY_SYSTEM.md](DISCOVERY_SYSTEM.md).

## Telegram integration

Unchanged from v1.4: `POST /api/auth/telegram` verifies `initData` with HMAC-SHA256 (bot token), checks `auth_date` age, registers or logs in through `auth_identities`, and returns a stateless signed bearer token. The Mini App keeps the token in memory, renews it automatically, and uses Telegram's theme, haptics, BackButton and share link.

## AI and n8n integration

What exists (v2.0.0):
- **Outbox events** written in the same transaction as the change: `game_result.recorded` (now with `level`, `baseScore`, `scoreMultiplier`) and `level.unlocked`. A dispatcher that pushes them to n8n is ⏳ (design in `backend/docs/database.md` §7).
- **Internal API** (bearer `INTERNAL_API_TOKEN`, disabled when unset):
  - `GET /api/internal/geo-objects/:code`: verified facts for prompt building.
  - `POST /api/internal/question-drafts`: stores an AI-generated question as `in_review`. If it has a `fact` reference, its answers are derived from verified knowledge; contradictions are rejected.
  - `POST /api/internal/discovery-drafts` (v2.4.0): stores an AI-generated Discovery item as `in_review`, validated like curated content (no coordinates without a verified object or named source, images only with licence and attribution).
- **Review**: `npm run questions -- list|show|approve|reject` and `npm run discoveries -- …`. Only `verified` questions and Discovery items are ever shown.

Rules: AI never decides correct answers, never writes verified rows, and is never called during answer validation or scoring.

Planned (⏳): an n8n workflow for draft generation, hints, explanations in other languages, category recommendations from `/me/stats`, and adaptive difficulty.

## Deployment architecture

`.github/workflows/deploy.yml` runs on every push to `main`. Over SSH, as the deploy user: fetch → export the new `backend/` to a staging directory → `npm ci --omit=dev` there → syntax and load check (the old API keeps running) → stop service → `git reset` → swap `node_modules` by renaming → start → health check; any failure after the stop rolls back to the previous commit and `node_modules` and starts the API again. Static files (`index.html`, `layers/`) are served by Nginx straight from the checkout. **Migrations and content import are manual** ([DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#deploying-a-release)).

After the API health check, the same job publishes the **public documentation** (`docs-site/tools/publish.sh`): it validates the Markdown sources, builds the static site for the deployed app version into `/home/projects/geoaigames-docs/releases/…`, validates the build and switches the `current` symlink atomically; Nginx serves `current` at `docs.geoaigames.joocha.com` (separate server block, installed by hand). The step is skipped until that directory exists, and a failure leaves the previous documentation online. Details: [RELEASE_PROCESS.md](RELEASE_PROCESS.md).

**Decision (2026-11-19): documentation as a static site built on the server, outside the game checkout.** Previous: no public documentation. New: Markdown per release in `docs-site/`, a dependency-free generator run by `deploy.yml` after the API is healthy, published to its own directory and subdomain. Reason: docs must follow deployed releases exactly, never appear before the app, survive failed builds, and be readable by AI agents without access to private infrastructure. The game's web root is the checkout itself, so building into it would expose drafts and couldn't be switched atomically. Implication: one-time DNS, certificate and Nginx setup; no migration.

## Decisions

- **2026-11-17: Level 1 stays client-run.** Previous: Atlas Quest computes its score in the browser, the server checks bounds. New: unchanged, plus a server-applied ×1 multiplier and scoring snapshot. Reason: preserve the working game exactly and keep existing results comparable. Implication: Level 1 points are bounds-checked, not computed, by the server. Moving it to the engine is on the roadmap (needs server-side country data and the find/name round generator).
- **2026-11-17: no PostGIS.** All relations the game needs are explicit, verified facts (`geo_object_countries`, `geo_object_links`), not spatial computations. Points are `numeric` lat/lon; line and area geometry lives in static layer files. Add PostGIS only when we need spatial queries (containment, distance) on the server.
- **2026-11-28: Discovery is one shared service, called after the reveal.** Previous: none. New: one engine, one endpoint and one client module for all games; games only describe the round. Reason: every current and future game gets Discoveries without its own implementation, and the answer path stays unchanged. Implication: migration `20261128000000` (three new tables), content import. Details and further decisions: [DISCOVERY_SYSTEM.md](DISCOVERY_SYSTEM.md#decisions).
- **2026-11-17: content as reviewed files, imported idempotently.** Knowledge and questions are versioned in git (reviewable diffs), validated by `content:check` and the test suite, and imported with `content:import`. AI drafts go into the database only, as `in_review`.
