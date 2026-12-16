# Development guide

## Repository layout

```
index.html                   Telegram Mini App (GENERATED, don't edit)
layers/                      lazy-loaded map layers (GENERATED)
web/index.html               older Web Game (unchanged)
tools/                       build scripts: build-app, build-map, fetch-layers, build-layers
  telegram-template.html     SOURCE of index.html
backend/                     Node.js API
  src/                       app, services, engine, content pipeline
  content/                   reviewed facts, questions and Discovery items (JSON)
  prisma/                    schema, migrations, constraint checks
  scripts/                   content, questions, discoveries, admin-unlock CLIs
  test/                      node:test suites (PGlite)
docs/                        this documentation
CLAUDE.md                    rules for AI coding sessions
```

## Setup

Requirements: Node.js `^20.19 || ^22.12 || >=24` (Prisma 7 CLI), PostgreSQL 13+ for a real database (tests don't need one).

```bash
cd backend
cp .env.example .env          # DATABASE_URL, TELEGRAM_BOT_TOKEN, SESSION_SECRET, INTERNAL_API_TOKEN (optional)
npm install
npm test                      # no database needed (PGlite)
npm run dev                   # API on 127.0.0.1:3020, restarts on change
```

Local database:
```bash
createdb atlas_quest
npm run db:migrate:deploy     # applies all migrations
npm run content:import        # facts + questions
```

Tools:
```bash
cd tools && npm install       # only needed for build-map (world-atlas)
npm run build-app             # template → ../index.html (+ backend/content/map-countries.json)
npm run fetch-layers          # Natural Earth GeoJSON + shaded relief → tools/.cache/ (keeps files already there)
npm run build-layers          # → ../layers/rivers.json, lakes.json + backend/content/layers-index.json
npm run build-geo-layers      # → ../layers/terrain.json (+ terrain/ tiles), roads.json, regions.json, cities.json
                              #   (optional: one layer, e.g. `node build-geo-layers.js terrain`)
npm run build-map             # world-atlas → tools/map.json (then build-app embeds it)
```
`build-app` keeps the bot username from the current `index.html` (`geoaigames_bot`) unless `BOT_USERNAME` is set.

Map layers (architecture: [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md#map-layers)):
- Background layers (terrain, roads, regions, cities) come from `build-geo-layers.js` (plain Node, no dependencies: it reads the uncompressed GeoTIFF and writes PNG tiles itself). It never touches rivers or lakes. About 160 MB of downloads in `tools/.cache/`; the outputs (≈ 1.3 MB JSON, ≈ 2.5 MB PNG) are committed like the other layers.
- After `build-layers` or `build-geo-layers`, **always run `build-app`**: it stamps each layer URL with the file's content hash (`?v=…`), so browsers never use a stale layer. `npm test` (`tooling.test.js`) fails if `index.html` carries an outdated hash.
- `LAYER_BASE` (optional): where layer files are fetched from, default `layers/` (same origin). A relative path or `https://` URL ending in `/`; another origin must send CORS headers. Kept from the current `index.html` unless set.
- HTTP caching (Nginx, set by an administrator; not in this repository): layer URLs change whenever their content changes, so `layers/` (JSON and terrain PNG tiles) can be served with a long `Cache-Control` (e.g. `public, max-age=604800`); **enable gzip for `application/json`** (the layer JSON shrinks about 3×; on a 400 kbps connection the Roads base file takes about 20 s uncompressed and about 3 s gzipped). Measured in Chromium: with ETag/Last-Modified only, a reload revalidates every layer file (304, no download); with `max-age`, they come from the browser cache without a request.; Nginx's default `ETag`/`Last-Modified` handle revalidation. Keep `index.html` short-lived (`no-cache`) so players get new hashes.

## Commands (backend)

| Command | What it does |
|---|---|
| `npm test` | all test suites |
| `npm run dev` / `npm start` | run the API |
| `npm run db:validate` / `db:status` / `db:migrate:deploy` | Prisma schema and migrations (through `scripts/prisma.js`, see below) |
| `npm run db:tools:install` | servers only: install the pinned Prisma CLI into `backend/db-tools/` |
| `npm run prisma -- <args>` | any other Prisma CLI command, e.g. `npm run prisma -- migrate resolve --applied <name>` |
| `npm run content:check` | validate `content/` (no DB) |
| `npm run content:import` | validate and import into `DATABASE_URL` |
| `npm run questions -- list [--status in_review] [--level hydro]` | review queue |
| `npm run questions -- approve <code> --by <name> [--note ".."]` | publish a draft |
| `npm run questions -- reject <code> --by <name> --note ".."` | reject a draft |
| `npm run discoveries -- list [--status in_review] [--subject geography]` | Discovery review queue (v2.4.0) |
| `npm run discoveries -- approve <code> --by <name> [--note ".."]` / `reject …` | publish or reject a Discovery draft |
| `npm run admin:unlock -- --telegram-id <id> --level <code> --by <admin>` | grant a level |

## Database migrations

1. Edit `prisma/schema.prisma`.
2. Generate the DDL against the previous schema: `npx prisma migrate diff --from-schema <old.prisma> --to-schema prisma/schema.prisma --script`.
3. Create `prisma/migrations/<timestamp>_<name>/migration.sql`: Part 1 the generated DDL, Part 2 hand-written CHECKs and triggers.
4. Additive only. Check with `grep -iE "drop|alter column|delete|truncate"`.
5. `npm test` applies all migrations to PGlite; add tests for new constraints. Optionally run `prisma/checks/schema_checks.sql` on a local Postgres.
6. Document it in `docs/DATABASE_SCHEMA.md` (including rollback) and `docs/CHANGELOG.md`.

### Database tools on the server

The API is installed with `npm ci --omit=dev` (by `deploy.yml`, and servers may also have `npm config get omit` = `dev`), and the Prisma CLI is a devDependency, so the live checkout has **no Prisma CLI** (`npm run db:status` → `sh: prisma: command not found` before 2.4.0's tooling fix). The CLI (~250 MB with its engines) is not needed to run the API and stays out of its `node_modules`.

Instead, `backend/db-tools/` is a separate, locked npm package containing only `prisma` at the exact version in `backend/package.json` (a test enforces this). On a server:
```bash
cd /home/projects/geographical-games/backend
npm run db:tools:install      # once, and again when db-tools/package-lock.json changes; ~2 s
npm run db:status             # now works
```
- `npm run db:*` and `scripts/repair.sh` call `scripts/prisma.js`, which uses `backend/node_modules/prisma` (development) or `backend/db-tools/node_modules/prisma` (server), refuses any other version than the pinned one, and prints the install command if neither is there.
- `db-tools/node_modules` is git-ignored and outside `backend/node_modules`, so deploys (`git reset --hard`, `rm -rf node_modules`, `npm ci --omit=dev`) leave it alone and the API never loads it. `deploy.yml` still never migrates.
- `prisma.config.js` is a plain object (no `import … from 'prisma/config'`), so it loads whichever of the two places the CLI comes from.
- No second checkout is needed: the live checkout is the deployed commit, so migrations are never ahead of the running code.

## Testing

`npm test` (63 tests in v2.0.0):
- `api.test.js`: Telegram auth, v1 sessions (compatibility).
- `scoring.test.js`: scoring, multipliers, partial scoring, answer validation, unlock rules, projection.
- `content.test.js`: content validity, fact derivation, rejection of contradictions.
- `levels.test.js`: levels, progression, engine sessions, duplicates, stats, internal API, v1 → v2 upgrade.
- `tooling.test.js`: Prisma CLI pins (development = server toolkit, never a runtime dependency), `prisma.config.js` loadable without the `prisma` package, db scripts through the wrapper, health check knows every migration.
- `discovery.test.js` (v2.4.0): Discovery engine, content validation, the shared API for Level 1, Levels 2–5 and a new game, privacy, fallbacks, AI drafts, v2.3 → v2.4 upgrade.
- `world-heritage.test.js`: the World Heritage tour: content, full games, every question, separation from the lifetime score and level, upgrade of a Level 5 player, health check.

Adding a game, level, round, question type or subject? Follow the Discovery checklist in [DISCOVERY_SYSTEM.md](DISCOVERY_SYSTEM.md#13-developer-integration-guide).

### Browser check
After a UI change, rebuild `index.html` and drive it in Chromium against a local API. The v2.0.0 release was checked this way: a small Node server served `index.html`, `layers/` and `createApp()` on PGlite with the seed content; Playwright replaced `telegram-web-app.js` with a stub carrying signed test `initData`; a full Level 1 and Level 2 game were played through the UI with screenshots. Keep such scripts outside the repo, or add them under `backend/test/` if they become part of CI.

## Deploying a release

Pushing to `main` deploys code automatically (`.github/workflows/deploy.yml`: fetch → export the new `backend/` to a staging directory → `npm ci --omit=dev` there → syntax and load check (the old API keeps running) → stop service → `git reset` → swap `node_modules` by renaming → start → health check; any failure after the stop rolls back to the previous commit and `node_modules` and starts the API again). It does **not** migrate or import content. Everything runs as the deploy user (the checkout's owner); `sudo` only for `systemctl`/`journalctl`. Run `npm`, `npm run db:*` and `scripts/repair.sh` on the server as that user too, never as root (`repair.sh` refuses).

### v2.0.0 deployment (manual steps, in this order)
The v2 API needs the v2 tables, so the database must be migrated **before** the code is deployed. The v1 API keeps working on the migrated schema (new columns are nullable and unused by v1), so migrating first is safe. Do it from a **separate temporary clone**, never from the live checkout:
```bash
# On the server, as the deploy user, BEFORE v2.0.0 reaches main:
set -a; . /home/projects/geographical-games/backend/.env; set +a        # DATABASE_URL
pg_dump "$DATABASE_URL" -Fc -f ~/backup-before-v2.0.0-$(date +%F).dump   # 1. backup
git clone --depth 1 --branch <v2.0.0 branch or tag> <repo URL> /tmp/geo-v2  # 2. separate checkout
cd /tmp/geo-v2/backend && npm ci                                          #    includes the Prisma CLI
npm run db:status                                                         # 3. expect 2 pending: 20261117000000_*, 20261117000100_*
npm run db:migrate:deploy                                                 # 4. additive migrations
npm run content:import                                                    # 5. facts + 80 questions
cd ~ && rm -rf /tmp/geo-v2
```
Then merge v2.0.0 into `main`; the workflow deploys the code and restarts the service.

Optional: set `INTERNAL_API_TOKEN` in `backend/.env` (`openssl rand -hex 32`) and restart the service to enable the n8n endpoints.

Verify after deploy:
```bash
curl -s http://127.0.0.1:3020/api/health
psql "$DATABASE_URL" -c "SELECT code, score_multiplier FROM game_levels ORDER BY number"
psql "$DATABASE_URL" -c "SELECT l.code, count(*) FROM question_bank q JOIN game_levels l ON l.id=q.level_id WHERE q.verification_status='verified' GROUP BY 1"
```
Open the Mini App: five cards; existing players see Level 2 unlocked if they have played Atlas Quest before.

Rollback: deploy the v1.4.8 commit. Leave the schema in place (v1 ignores it); full schema rollback SQL is in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#rollback-of-20261117000000--20261117000100).

### v2.1.0 deployment (manual steps, in this order)
Migration `20261118000000_v2_1_score_progression` adds `user_profiles.level` and `game_results.scoring_version` and switches the catalog to the new scoring scale and score-threshold unlocks. Unlike v2.0.0, **the old API must not run on the migrated database**: v2.0.0 code would read the new rules without knowing the new scale. It would reject Level 1 games and record engine games with odd scores, permanently. So the API stays **stopped** from the migration until the new code is deployed (a few minutes of downtime). No content import is needed.
```bash
# On the server, as the deploy user, BEFORE v2.1.0 reaches main:
set -a; . /home/projects/geographical-games/backend/.env; set +a        # DATABASE_URL
pg_dump "$DATABASE_URL" -Fc -f ~/backup-before-v2.1.0-$(date +%F).dump   # 1. backup
git clone --depth 1 --branch <v2.1.0 branch or tag> <repo URL> /tmp/geo-v21  # 2. separate checkout
cd /tmp/geo-v21/backend && npm ci
npm run db:status                                                         # 3. expect 1 pending: 20261118000000_*
sudo systemctl stop geography-game-api                                    # 4. stop the v2.0.0 API
npm run db:migrate:deploy                                                 # 5. migrate
cd ~ && rm -rf /tmp/geo-v21
```
Then **immediately** merge v2.1.0 into `main`. The workflow deploys the code and starts the service. If the deploy can't happen right away, start the old API only after rolling the catalog back ([DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#rollback-of-20261118000000)).

Verify after deploy:
```bash
curl -s http://127.0.0.1:3020/api/health
psql "$DATABASE_URL" -c "SELECT number, unlock_rule FROM game_levels ORDER BY number"          # total_score 1000/3000/6000/10000
psql "$DATABASE_URL" -c "SELECT code, config->'scoring' FROM game_modes WHERE level_id IS NOT NULL ORDER BY sort_order"
psql "$DATABASE_URL" -c "SELECT count(*) FILTER (WHERE scoring_version IS NULL) AS legacy, count(*) AS total FROM game_results"
```
Open the Mini App: the home screen shows `Name (Score: … | Level: …)`. Existing players keep every level they had unlocked; their old scores appear ÷10. Players who still have the old page open get "Couldn't save this game" once (old-scale score rejected); reopening the Mini App fixes it.

### v2.4.0 deployment (manual steps, in this order)
Migration `20261128000000_v2_4_discovery` only **creates three new tables** (`discovery_items`, `discovery_item_translations`, `discovery_views`). It touches no existing table, so it is safe with either the v2.3.0 or the v2.4.0 API running: v2.3.0 ignores the tables, and v2.4.0 without them (or without content) plays normally and shows no Discoveries. Run it in the **live checkout** once it has the v2.4.0 code (it needs the database tools above; no second checkout):
```bash
cd /home/projects/geographical-games/backend                             # the deployed v2.4.0 checkout
set -a; . ./.env; set +a                                                  # DATABASE_URL (for pg_dump/psql)
pg_dump "$DATABASE_URL" -Fc -f ~/backup-before-v2.4.0-$(date +%F).dump   # 1. backup
npm run db:tools:install                                                  # 2. Prisma CLI into db-tools/ only
npm run db:status                                                         # 3. expect 1 pending: 20261128000000_v2_4_discovery
npm run db:migrate:deploy                                                 # 4. migrate (API may keep running)
npm run db:status                                                         #    "Database schema is up to date!"
npm run content:check && npm run content:import                           # 5. 59 Discovery items (questions unchanged)
psql "$DATABASE_URL" -X -f prisma/checks/health_check.sql                 # 6. "6 of 6 applied", "59 verified (35 on the map)"
```
No restart is needed: the API reads the new tables on the next request. `bash scripts/repair.sh` does steps 1–6 (and a restart) in one go. Before merging, freeze the public documentation with the deploy date (`node docs-site/tools/docs.js freeze 2.4.0 --date <YYYY-MM-DD>`), otherwise the documentation step of the deploy fails and the 2.3.0 documentation stays online ([RELEASE_PROCESS.md](RELEASE_PROCESS.md)).

Verify after deploy:
```bash
psql "$DATABASE_URL" -c "SELECT verification_status, count(*), count(*) FILTER (WHERE lat IS NOT NULL) AS on_map FROM discovery_items GROUP BY 1"  # verified 59 / 35
```
Play a round in the Mini App: after the answer, "✦ Discover" chips appear under Next, and diamonds on the map. Optional switch: `DISCOVERY_ENABLED=false` in `backend/.env` + restart turns Discovery off without a deploy.

Rollback: deploy the v2.3.0 commit; it ignores the new tables. Schema rollback (only if needed, after `pg_dump`): [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#rollback-of-20261128000000).

### World Heritage tour deployment
Migration `20261217000000_world_heritage_tour` only adds. Order: deploy the code, then migrate and import. Until then the five levels work as before and the tour isn't shown.
```bash
cd /home/projects/geographical-games                                      # the live checkout, after the deploy
bash backend/scripts/repair.sh --check                                    # read-only; expects the new migration to be missing
bash backend/scripts/repair.sh                                            # backup, migrate, import content, restart, check again
```
By hand instead: `pg_dump`, then in `backend/`: `npm run db:tools:install`, `npm run db:status`, `npm run db:migrate:deploy`, `npm run content:check && npm run content:import`.

Verify: the health check says `OK levels`, `OK tour world_heritage` and `OK questions world_heritage` (81 verified); in the Mini App the tour is the last card and your score and level are unchanged. Rollback: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#rollback-of-20261217000000) (**hide the tour first**).

### Public documentation
Every release also needs its public documentation (`docs-site/`): generate, review, freeze, commit with the release. The deploy publishes it after the API is healthy. Full process and the one-time server setup: [RELEASE_PROCESS.md](RELEASE_PROCESS.md). Tests: `cd docs-site && npm test`.

## Health check and repair

**Check (read-only, safe any time):**
```bash
cd /home/projects/geographical-games
bash backend/scripts/repair.sh --check
# or directly:  psql "$DATABASE_URL" -f backend/prisma/checks/health_check.sql
```
This prints one row per check (`OK` / `FAIL` / `INFO`) and a `SUMMARY`: migrations applied, the columns and triggers the code needs, the five levels with their multipliers and unlock rules, the scoring rules, verified questions per level (a game needs 10), knowledge objects, and some player information. Every `FAIL` names its fix. It also works on a half-migrated or empty database. It runs in a `READ ONLY` transaction and writes nothing.

**Repair (database + reload):**
```bash
bash backend/scripts/repair.sh          # asks before changing anything; --yes to skip the prompt
```
1. `pg_dump` backup to `~/backups/geo-<date>.dump` (always, before any change).
2. The database tools: the pinned Prisma CLI in `backend/db-tools/` ([Database tools on the server](#database-tools-on-the-server)), installed with `npm run db:tools:install` if missing. Everything runs in the live checkout, which is the deployed commit, so the database is never migrated ahead of the running code. (Until 2.4.0 the script made a temporary clone and ran `npm ci` there, which failed on servers with `npm config get omit` = `dev`.)
3. Pending migrations: stop the API, then `prisma migrate deploy`. A failed migration, or a status it can't read, stops the script and leaves the database unchanged.
4. `npm run content:import` (idempotent).
5. Restart the service, wait for `/api/health`, run the health check again; exit 1 if anything still fails. If a step fails after the API was stopped, the API is started again.

**Migrations applied by hand (baseline):** if the health check says *"schema exists but Prisma's history (_prisma_migrations) is missing"*, the migrations were run with `psql` instead of `prisma migrate deploy`. The game works, but `migrate deploy` refuses such a database (P3005), so the next migration could never be deployed. Fix it once with:
```bash
bash backend/scripts/repair.sh --baseline
```
This records each migration as applied (`prisma migrate resolve --applied`) **only if** Prisma's drift check (`migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`) shows the database matches the schema exactly **and** every other health check passes. It changes no table and no data. Production needed this on 2026-11-18. From then on, apply migrations only with `npm run db:migrate:deploy` or `repair.sh`, never with `psql -f migration.sql`.

Why not a single SQL file: migrations must go through `prisma migrate deploy` so `_prisma_migrations` stays correct, and content import derives and validates answers in Node. So SQL is used only for checking.

`prisma/checks/schema_checks.sql` is different: it tests constraints by inserting rows (then rolls back) and is meant for local or staging databases, never production.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Deploy: `rm: cannot remove 'node_modules/.cache/jiti': Permission denied` (before 2026-12-01) | The Prisma CLI (run as root, e.g. `sudo bash repair.sh` or `sudo npm run db:*`) cached `prisma.config.js` into `backend/node_modules/.cache/jiti` as root. Fixed: the wrapper disables that cache, `repair.sh` refuses root, and the deploy renames `node_modules` instead of deleting it. Clean up once on the server as an admin: `ls -ld backend/node_modules backend/node_modules/.cache backend/node_modules/.cache/jiti`, `find backend/node_modules backend/db-tools/node_modules ! -user <deploy-user>`, then `sudo chown -R <deploy-user>:geogame backend/node_modules backend/db-tools/node_modules` and `sudo rm -rf backend/node_modules/.cache backend/.node_modules.old.*` (caches and replaced dependencies only) |
| Deploy prints "files the deploy user can't remove" | Same cause (files in `node_modules` owned by another user). The deploy still succeeds; run the printed `sudo chown`/`sudo rm` once |
| Levels 2–5 show "Open in Telegram to unlock" | not signed in (normal browser), or `/api/levels` failed: check `journalctl -u geography-game-api` |
| `409 no_questions` | content not imported: `npm run content:import` |
| Rivers/lakes don't appear | `layers/*.json` not served at the Mini App's origin: check Nginx static root |
| `content:check` "is not in layers-index.json" | run `npm run build-layers` in `tools/` |
| Tests hang | a `before` hook failed and left PGlite open; run one file with `node --test --test-reporter=spec test/<file>` to see the error |
| `node` fails with `Library not loaded: libsimdjson…` (macOS Homebrew) | Homebrew upgraded simdjson without rebuilding node: `brew reinstall node` |
| `/api/internal/*` → 503 | `INTERNAL_API_TOKEN` unset or shorter than 32 characters |
| Level 2–5 "Couldn't start the game" | no questions in the database (`409 no_questions`): `bash backend/scripts/repair.sh` (runs the content import) |
| Anything unclear after a deploy | `bash backend/scripts/repair.sh --check` |
| `npm run db:status` → `sh: prisma: command not found` or "Prisma CLI x.y.z is not installed" | the API is installed without dev dependencies: `npm run db:tools:install` ([Database tools on the server](#database-tools-on-the-server)) |
| `db:tools:install` succeeds but `migrate` can't find its engine | the CLI's install script was blocked or couldn't download the engine: check `npm config get ignore-scripts` (must be `false`) and outbound HTTPS, then run `npm run db:tools:install` again |

## Coding conventions
See `CLAUDE.md`. In short: plain SQL with parameters; pure logic in `src/engine/`; additive migrations; codes not enums; backend decides scores and unlocks; every behaviour change comes with tests and docs.
