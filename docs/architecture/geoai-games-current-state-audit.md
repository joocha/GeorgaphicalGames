# GeoAI Games: current state audit (Phase 1)

| | |
|---|---|
| Date | 2026-12-17 |
| Audited commit | `276c113` ("v1.7.4", 2026-12-01), branch `main`; app version in `backend/package.json`: 2.4.0 |
| Scope | Read-only analysis. No project code, configuration, database or deployment was changed |
| Status | Phase 1 complete. Phase 2 needs the owner's explicit approval |

**How to read this report.** Statements carry one of these labels where it matters:

- **[Verified]**: read in the code, or observed by running the code in an isolated copy with a temporary in-memory database.
- **[Documented]**: stated by the project's own docs or by the owner, not independently confirmed.
- **[Assumption]**: an inference.
- **[Recommendation]**: a proposal, not a description of what exists.
- **[Unknown]**: could not be established.

Unlabelled descriptions of code in sections 2 to 9 are verified.

> **Before committing this file:** the project docs state that the GitHub repository is public and that the web server exposes `/docs/`. This report describes unfixed weaknesses (sections 8.3 and 9.2). Keep it uncommitted, or private, until they are resolved.

---

## 1. Executive summary

**The existing system is a good foundation, and no rewrite is needed.** The backend question engine, the content pipeline, the draft review workflow and the Discovery system already cover a large part of the planned platform. All 120 backend tests and all 11 documentation tests passed on the audited commit.

The extension is mostly additive, but five things must be settled first:

| # | Finding | Why it matters |
|---|---|---|
| 1 | **Any new game's points count towards the geography unlocks.** The lifetime score sums every row in `game_results`. | A History game would unlock Hydro, Earth and so on. This breaks the rule "do not change competitive scoring" unless it is handled first. |
| 2 | **Every question must belong to a `game_levels` row**, and every active level appears on the home screen and counts towards the player's level. | Adding History as "Level 6" would raise existing Level 5 players to Level 6 immediately. |
| 3 | **Level 1 scores can be faked.** In the test, 38 scripted requests took a new account to Level 5 in under a second. | Leaderboards and any XP derived from scores would not be trustworthy. |
| 4 | **The code stores Telegram first name, last name, username and photo link.** The owner's earlier decision was nickname plus Telegram ID only. | The project's own privacy decision is not implemented. It should be settled before collecting learning profiles. |
| 5 | **Pushing to `main` deploys to production without running the backend tests**, there is no staging environment, and no scheduled backup was found. | Every later phase carries more risk than it needs to. |

**Overall reuse assessment** (section 10 has the detail): the question engine, answer validation, sessions, provenance and review states can be reused. Discovery, levels, the content pipeline and the AI draft API need limited extension. The knowledge topics, cross-subject links, Knowledge XP, personal library, spaced repetition and the generation workflow are new.

**Recommended next step:** a small "Phase 2" that fixes the safety items and separates new subjects from geography progression, before any new category is built.

---

## 2. Current system architecture

| Area | Current state |
|---|---|
| Player app | `index.html`: one static file (about 208 KB) with no framework, generated from `tools/telegram-template.html` by `tools/build-app.js`. The country map is embedded |
| Second app | `web/index.html`: an older standalone browser game with five modes. Local storage only; it never calls the API |
| Backend | Node.js (ES modules), Express 5, `pg` with parameterised SQL. Two runtime dependencies. Listens on `127.0.0.1:3020` only |
| Database | PostgreSQL. Prisma owns the schema and migrations only; there is no ORM at runtime |
| Content | JSON files in `backend/content/`, validated and imported by a command-line tool |
| Static assets | `layers/`: about 1.5 MB of JSON and 2.5 MB of terrain images, loaded on demand |
| Hosting | One VPS: Nginx, a systemd service and PostgreSQL [Documented] |
| Public docs | `docs-site/`: a static site built from versioned Markdown |

**Application entry points:** `backend/src/server.js` (API), `index.html` (Mini App), `web/index.html` (web game), `backend/scripts/*.js` (administration), `docs-site/tools/docs.js` (documentation).

**External services in use**

| Service | Use |
|---|---|
| Telegram | Mini App host, signed launch data, `telegram-web-app.js` |
| Wikimedia Commons | Discovery images, loaded by the player's device when an item is opened |
| GitHub and GitHub Actions | Source and deployment |
| n8n | API endpoints exist for it; the workflows are not in this repository |

No AI provider is called anywhere in the repository.

---

## 3. Architecture diagram

Solid lines exist in the repository. Dashed lines are documented or planned, but are not implemented here.

```mermaid
flowchart LR
  subgraph Clients
    TG[Telegram Mini App<br/>index.html]
    WEB[Web game<br/>web/index.html<br/>local storage only]
  end

  subgraph VPS
    NGX[Nginx]
    API[Express API<br/>127.0.0.1:3020]
    PG[(PostgreSQL<br/>21 tables)]
    STATIC[Static files<br/>index.html, layers/]
    DOCS[Docs site]
  end

  CONTENT[backend/content/*.json] -->|content:import, manual| PG
  REVIEW[Review CLI<br/>questions / discoveries] --> PG
  GH[GitHub main] -->|Actions over SSH| VPS

  TG --> NGX
  WEB --> NGX
  NGX --> STATIC
  NGX -->|/api/| API
  NGX --> DOCS
  API --> PG
  PG -.->|outbox_events, no dispatcher yet| N8N[n8n]
  N8N -.->|/api/internal, bearer token| API
  N8N -.-> LLM[AI model]
  TG -->|images| WM[Wikimedia Commons]
```

---

## 4. Frontend and backend structure

### 4.1 Frontend

**Screens in the Mini App:** sign-in, home with level cards, Level 1 start, Levels 2 to 5 intro, game, result.

| Component | Role | Reuse for new subjects |
|---|---|---|
| `renderEQ()`, `submitEQ()` | Renders and submits engine questions for all four answer modes | Good; assumes a map is always visible |
| `makeMap()`, `LAYERS`, `GeoData` | SVG map, zoom, layers, markers | Good for place-based topics |
| `Discovery` | Chips and a detail sheet after each round | Good; already subject-neutral |
| `goHome()` | Lists **every** level returned by the API | Needs a category step |
| Sign-in gate | Telegram login, token renewal | Reuse unchanged |

**Limits for new categories:** there is no image area in a question, no way to hide the map for questions without a location, and no interface translation (all text is English in the template).

### 4.2 Backend modules

| Module | Role |
|---|---|
| `src/app.js` | Routes and access guards |
| `src/auth/` | Telegram launch data verification, signed access tokens |
| `src/services/` | `players`, `sessions`, `levels`, `progression`, `stats`, `discovery`, `internal` |
| `src/engine/` | Pure logic: question types, evaluation, scoring, presentation, Discovery selection, map projection |
| `src/content/` | Content validation and idempotent import |
| `scripts/` | Content import, draft review, level grants, repair and health check |

### 4.3 API endpoints

| Method and path (under `/api`) | Access | Purpose |
|---|---|---|
| `GET /health` | Public | Process is alive (does not test the database) |
| `POST /auth/telegram` | Signed launch data | Register or sign in |
| `GET /me` | Player | Profile, bests, progress |
| `GET /me/stats` | Player | Statistics (no screen uses it yet) |
| `GET /levels` | Player | Levels, unlock state, progress |
| `POST /sessions` | Player | Start a game |
| `POST /sessions/:id/answers` | Player | Answer one engine round |
| `POST /sessions/:id/complete` | Player | Finish and store the result |
| `POST /sessions/:id/abandon` | Player | Leave a game |
| `POST /discoveries` | Player | Related items for an answered round |
| `POST /discoveries/:id/open` | Player | Record that an item was opened |
| `GET /internal/geo-objects/:code` | Internal token | Verified facts about one object |
| `POST /internal/question-drafts` | Internal token | Store an AI question as a draft |
| `POST /internal/discovery-drafts` | Internal token | Store an AI Discovery item as a draft |

---

## 5. Database schema analysis

The live database was **not** accessed. This section comes from `schema.prisma` and the six migrations, which were applied to a temporary in-memory database during the audit.

### 5.1 Tables

All primary keys are UUIDs unless noted. "Cascade" means rows are deleted with their parent.

| Table | Purpose | Key relationships and rules |
|---|---|---|
| `users` | Player account, no provider IDs | Parent of all player data |
| `user_profiles` | Display name, avatar, locale, level | PK and FK `user_id` (cascade). `level` can never decrease (trigger) |
| `auth_identities` | Telegram identity | FK `user_id` (cascade). Unique (`provider`, `provider_user_id`). `provider_data` is JSON |
| `games` | Game catalogue | Unique `code` |
| `game_modes` | Playable variants and their rules | FK `game_id`, nullable FK `level_id`. Unique (`game_id`, `code`). Rules in `config` JSON |
| `game_levels` | Five levels, multiplier, unlock rules | Unique `number` (1 to 99) and `code` |
| `user_level_unlocks` | Permanent unlocks | PK (`user_id`, `level_id`) |
| `game_sessions` | One play-through | FK user (cascade), mode, level. Multiplier and scoring rules are snapshotted |
| `game_results` | Final results, append-only | Composite FK to the session. Unique `session_id`. Updates blocked by trigger |
| `game_answers` | Each engine round: question, answer, points | Unique (`session_id`, `round_index`). Answered once (trigger) |
| `question_bank` | Questions and correct answers | **`level_id` is required.** Nullable FK to `geo_objects` and `data_sources` |
| `data_sources` | Source name, licence, attribution | Unique `code` |
| `countries` | Country names used on the map | Unique `code` and `name` |
| `geo_objects` | Rivers, peaks, deposits and so on | Unique `code`, optional coordinates or layer geometry |
| `geo_object_countries` | Object to country relations | PK (`object_id`, `country_id`, `relation`) |
| `geo_object_links` | Object to object relations | PK (`object_id`, `related_object_id`, `relation`) |
| `country_resource_stats` | Mineral statistics with year and source | Unique per country, resource, metric, year and source |
| `discovery_items` | Short educational extras | Has `subject`; links held as indexed text arrays |
| `discovery_item_translations` | Item text per language | PK (`item_id`, `language`) |
| `discovery_views` | What each player saw or opened | PK (`user_id`, `item_id`) |
| `outbox_events` | Events awaiting delivery | Status, attempts, retry time. **No dispatcher exists** |

**Indexes.** Present for the main access paths: results by mode and score (leaderboards), results and sessions by player, questions by level and status, Discovery link arrays (GIN), outbox polling.

**Integrity is strong.** CHECK constraints require a reviewer for verified content, an attribution and licence for every Discovery image, valid coordinates, and https links. Triggers protect finished sessions and results.

### 5.2 Content currently in the repository

| Content | Count |
|---|---|
| Verified questions | 168: Hydro 110, Earth 20, Resources 20, Master 18 |
| Questions whose answers derive from the knowledge base | 74 of 168; the other 94 carry a typed answer and a source |
| Geographic objects / country relations / object links | 95 / 139 / 42 |
| Resource statistics | 35 |
| Discovery items | 59 (35 on the map, 53 with an image), all geography, all English |
| Sources | 6 |

Earth, Resources and Master have 18 to 20 questions for 10-round games, so repeats start by the second or third game.

### 5.3 Reuse and extension

| Use as is | Extend | Do not reuse for new subjects |
|---|---|---|
| `users`, `auth_identities`, `game_sessions`, `game_results`, `game_answers`, `data_sources`, `user_level_unlocks` | `game_levels`, `games`, `question_bank`, `discovery_items`, `outbox_events` (dispatcher) | `geo_objects` as a store for people, events or ideas; `country_resource_stats` |

### 5.4 Missing entities

Subjects and category tree; knowledge topics (person, event, monument, invention, script, celestial body); links between topics; extended articles; media assets; page-level citations; learner progress per topic; saved items; Knowledge XP; content gaps and generation jobs; review history.

### 5.5 Conflicts and migration risks

| Risk | Evidence | Consequence |
|---|---|---|
| Lifetime score sums all games | Tested: a History game added 135 points to the lifetime total | Unlocks geography levels |
| New level changes player level | Tested: a Level 5 player became Level 6 as soon as an always-open sixth level existed. The level can never be lowered | Permanent side effect on existing players |
| The engine needs a level | Tested: an engine mode without `level_id` returns HTTP 500 | Each new category needs a level row, or an engine change |
| Question types and answer modes are fixed by CHECK constraints | Tested: `TIMELINE` and `order` were rejected | Timeline questions need a constraint replacement |
| `question_bank.data_year` accepts 1800 to 2200 | Tested: -2560 was rejected | Historical dates need their own fields. Do not widen this column: it means "year of the statistic" |
| `health_check.sql` expects exactly five levels, with multiplier equal to level number | Read in the code | It would report FAIL after adding a level, and `repair.sh` would exit with an error |

---

## 6. Existing game modes and levels

### 6.1 Modes

| | Level 1, Atlas Explorer | Levels 2 to 5 (Hydro, Earth, Resource, Master) | Web game (separate app) |
|---|---|---|---|
| Category | Countries | Water; relief; minerals; mixed | Countries; capitals and cities; water; relief; border journey |
| Question types | Find it on the map; name the highlighted country | 9 supported types, 8 used in content | 4-option quiz; route finding |
| Question source | Embedded country map | `question_bank` | Arrays inside the HTML file, without sources |
| Validation | In the player's browser | On the server | In the browser |
| Difficulty | Easy, Hard | 1 to 3 per question, served mixed | None |
| Points per correct answer | Easy 10, Hard 20, plus a streak bonus | 10 plus streak bonus, times 2 to 5 | 100 plus streak bonus; 150 per star |
| Result storage | Server, checked against bounds only | Server, computed from stored answers | Local storage only |
| Randomisation | Shuffled country pool | Shuffled questions and options | Shuffled |
| Repeat prevention | Within a game only | Avoids the last 30 rounds of the level | Within a game only |
| Feedback | Correct or wrong and the country name; no explanation | Correct answer, explanation, source, map reveal | Correct answer and a fact |

After either kind of server-connected round, Discovery may add related items.

### 6.2 Coverage of the geography categories you listed

| Category | Telegram | Web game |
|---|---|---|
| Countries | Level 1 | Yes |
| **Capitals** | **No playable mode** | Yes |
| Mountains | Level 3 | Yes |
| Rivers and lakes | Level 2 | Yes |
| Seas, oceans, straits, canals, waterfalls | Level 2 | Partly |
| Volcanoes, passes, canyons, tunnels | Level 3 | No |
| Minerals | Level 4 | No |
| Climate, deserts, population, trade routes | Level 5 | Partly |
| Border journey | No | Yes |

The database catalogue contains rows for the web game modes, but the web game never sends results to the server. Its facts have no sources, so they must be verified before being moved into the question bank.

### 6.3 Session lifecycle

`in_progress`, then `completed` or `abandoned`. Starting a game abandons an unfinished game of the same `games` row. Engine questions and correct answers are fixed at the start, rounds must be answered in order and only once, and the result is written with its outbox event in one transaction.

### 6.4 Reuse for new subjects

**[Verified]** A temporary History level with ten text-only single-choice questions was playable end to end through the API without any backend code change. Single choice, multiple choice, true/false and matching are subject-neutral. What is missing is separation from geography progression, question images, a map-free layout and timeline questions.

### 6.5 Defects found

| Defect | Severity | Detail |
|---|---|---|
| Retry after a timeout can trap the player | Medium | The app gives up after 8 seconds. If the server had already saved the answer, a retry returns 409 `round_already_answered` (tested) and the code shows no Next button, so the player must leave the game |
| Same problem when saving a result | Medium | A repeated `complete` returns 409 `session_closed` (tested), so the app keeps showing "Couldn't save this game" although it was saved |
| Level 1 result is trusted within bounds | High before leaderboards or XP | See section 8.3 |

---

## 7. Telegram integration

| Topic | Finding |
|---|---|
| Bot architecture | **The repository contains no bot code.** The integration is a Mini App opened from `t.me/geoaigames_bot/play` |
| Messages, inline keyboards, callbacks, webhook | **None in the repository.** Any such handling is elsewhere [Unknown] |
| User identification | Telegram launch data, verified on the server with HMAC-SHA256 and a constant-time comparison |
| Freshness | Launch data older than 5 minutes is refused by default |
| Session | Signed access token, 24 hours by default, kept in memory. No revocation list |
| Game initialisation | Sign-in, then `GET /levels`, then `POST /sessions` |
| Error handling | Separate screens for expired, invalid, unavailable and offline states |
| Telegram features used | Theme, haptics, back button, cloud storage for Level 1 bests, share link |

**n8n.** The repository has three internal endpoints and an outbox table, but no workflow files and no dispatcher. The owner has said that an n8n bot reads the database to answer clients [Documented]. If so, it depends directly on table and column names, so schema changes could break it without any test noticing. Its queries and database role are [Unknown].

### 7.1 Personal data

**[Verified]** A test sign-in stored the display name (first and last name), avatar link, and a JSON snapshot with username, first name, last name, photo link and launch context. They are refreshed at every sign-in.

This conflicts with the owner's earlier decision: no personal names, only a chosen nickname linked to the Telegram ID. The draft public privacy page accurately describes the current storage, so it would need to change too. There is no self-service export or deletion.

### 7.2 Adding modes without breaking Telegram

- Keep the sign-in, the existing endpoints and their response fields unchanged; add fields and endpoints only.
- Use the Mini App's start parameter for deep links to a category. The server already receives it.
- Keep `GET /levels` limited to geography, and serve new subjects from a new endpoint. Mini App pages already open on players' devices render whatever `/levels` returns.

---

## 8. Scoring and player progress

### 8.1 Rules

`answer points = round((base points × fraction + streak bonus) × level multiplier)`

| | Base | Streak bonus | Multiplier | Maximum per game |
|---|---|---|---|---|
| Level 1 Easy | 10 | up to 5 | ×1 | 135 |
| Level 1 Hard | 20 | up to 10 | ×1 | 270 |
| Levels 2 to 5 | 10 | up to 5 | ×2 to ×5 | 270 to 675 |

Question difficulty does **not** affect points. Multi-select and matching questions give partial points; only a fully correct answer continues the streak.

### 8.2 Progress, statistics and history

- **Unlocks:** lifetime score of 1,000 / 3,000 / 6,000 / 10,000 for Levels 2 to 5. Unlocks are permanent.
- **History:** results from before version 2.1 are stored unchanged and divided by 10 when read. This is careful, well-tested work and should not be touched.
- **Statistics:** totals, accuracy, response time, per level and per category. The endpoint exists, the screen does not.
- **Leaderboards:** not implemented. Example queries are documented and a suitable index exists.

### 8.3 Level 1 trust problem

**[Verified]** A test account sent perfect Hard results without playing. After 38 games it had 10,260 points and all five levels, in about a quarter of a second. The server checks that a result is arithmetically possible, but not that it was played, and the API has no rate limit. Nginx limits, if any, are [Unknown].

This is a known design decision in the project docs. It is acceptable for personal progress, but not for public rankings or XP.

### 8.4 Adding Knowledge XP safely [Recommendation]

1. Store XP in its own append-only table, never in `game_results.score`, `user_profiles.level` or the lifetime score.
2. Do not reuse `game_results.xp_earned`: it already means web game XP.
3. Award XP only from events the server can verify: engine answers, and a first correct answer on a topic. Level 1 should earn none until it is server-scored.
4. Give each award a unique key (player, rule, source) so retries never count twice.
5. Exclude new educational games from the lifetime score by an explicit flag, defaulting to today's behaviour for existing games.

---

## 9. Deployment and CI/CD

### 9.1 Current process

Push to `main` → GitHub Actions connects over SSH → the new backend is installed and checked in a staging folder → the API stops → code and dependencies are swapped → the API starts → health check → automatic rollback of **code** on failure → documentation is published. Migrations and content import are manual.

The deployment script is well built: checks before the stop, quick switch, rollback, and no root use beyond service control.

### 9.2 Findings

| Area | Finding | Level |
|---|---|---|
| Tests before deploy | Backend tests are not run by any workflow. The docs workflow runs separately and does not block deployment | High |
| Web root | The docs record that Nginx serves the whole checkout, so `/.git/`, `/docs/` and `/CLAUDE.md` were reachable, and that a deny rule was still to be added [Documented]. `backend/.env` sits inside the same checkout; whether file permissions block it is [Unknown] | **Check first** |
| Backups | `repair.sh` and the release guide take a `pg_dump` before changes. No scheduled or off-server backup and no restore test were found | High |
| Staging | None | Medium |
| Monitoring | No metrics, alerts or error tracking. Logs go to the systemd journal. `/api/health` does not test the database | Medium |
| Rate limiting | None in the API. Nginx configuration for the game is not in the repository | Medium |
| Release state | `package.json` says 2.4.0; the roadmap says 2.4.0 is not deployed; the 2.4.0 public docs are still a draft. Since a push deploys, the code is probably live [Assumption], but whether its migration and content are applied is [Unknown] | Medium |
| Version names | Git messages (1.7.4) and the app version (2.4.0) differ, and there are no Git tags, so a rollback target is hard to identify | Low |
| Supply chain | The SSH action is pinned to a tag, not a commit. `npm audit` reported 0 known issues in production dependencies | Low |
| Secrets | A pattern scan of the Git history (map data and generated pages excluded) found only the placeholder database URL | Good |

### 9.3 Documentation quality

Documentation is unusually thorough. Items to correct:

- `CLAUDE.md` says a documentation failure fails the deployment; the workflow now only warns.
- `ROADMAP.md` describes versions 2.1 and 2.4 as not yet deployed, next to statements that 2.3 is live.
- The development guide mentions 63 tests; there are 120.
- Not documented: the game's Nginx configuration, backup schedule, restore procedure, and the n8n workflows.

---

## 10. Existing functionality reuse matrix

### 10.1 New categories

All eight can use the engine's existing choice and matching questions. They are EXTEND because each needs the track separation in section 13 and new verified content.

| Category | Class | Specific needs |
|---|---|---|
| History and Civilizations | EXTEND | Dates before 1800, timeline questions |
| Science and Famous Scientists | EXTEND | Person topics, portraits with licences |
| Wars and Military History | EXTEND | Stricter sourcing, neutral wording and an age rating; disputed claims need two or more sources |
| Architecture and Engineering Wonders | EXTEND | Question images; the map is reusable |
| World and Cultural Heritage | EXTEND | Best first fit: places on the map. Reuse terms of the chosen heritage dataset: INVESTIGATE |
| Writing Systems and Languages | EXTEND | Font coverage in Telegram, or images of scripts |
| Inventions and Technological Progress | EXTEND | Disputed "first inventor" claims, timeline |
| Astronomy and Space | EXTEND | Map-free layout, images |
| Richer explanations in geography | EXTEND | Levels 2 to 5 have explanations; Level 1 has none |

### 10.2 Knowledge management

| Feature | Class | Basis |
|---|---|---|
| Questions and multiple-choice answers | REUSE | `question_bank` |
| Correct answer explanations | REUSE | Required by the content validator |
| Short facts | REUSE | `discovery_items` |
| Categories and subcategories | EXTEND | Codes exist; no tree or subject table |
| Images and media | EXTEND | Discovery items only, linked from Wikimedia |
| Sources and verification status | EXTEND | Works, but a question names only a general source such as "Wikipedia", not the page |
| Difficulty classification | REUSE | 1 to 3 |
| Age classification | NEW | No field exists |
| Extended educational content | NEW | Discovery text is limited to 500 characters |
| Related topics | NEW | See 10.4 |
| Player knowledge history | EXTEND | `game_answers`, `discovery_views` |
| Personal library | NEW | |

### 10.3 Learning after an answer

| Feature | Class | Basis |
|---|---|---|
| Correct answer | REUSE | All modes |
| Short explanation | EXTEND | Missing in Level 1 |
| Interesting facts | REUSE | Discovery. Coverage is thin: items link to 63 of the 174 map countries, and Georgia is not among them |
| Additional information | EXTEND | External "Read more" link today |
| Explore related topics | NEW | Needs topic links and a topic screen |

### 10.4 AI, connections and personalisation

| Feature | Class | Basis |
|---|---|---|
| Search approved knowledge first | NEW | Only lookup by exact object code exists |
| Detect missing content | EXTEND | Counts per category are already queryable |
| Generate questions and explanations | NEW | Workflow in n8n; the draft endpoints exist |
| Verify claims against sources | NEW | Structural validation exists; no claim checking |
| Approval before publishing | REUSE | Draft states, reviewer constraint, review CLI |
| Store approved content | REUSE | |
| Periodic gap detection | NEW | Scheduled job |
| Cross-subject connections | NEW | **[Verified]** Discovery returns only items of the round's own subject, even when they share a topic |
| Player knowledge profile, weak subjects | EXTEND | `/me/stats` gives accuracy per category |
| Adaptive selection | EXTEND | Selection accepts a difficulty range; not per player |
| Spaced repetition | NEW | |
| Knowledge XP | NEW | |

---

## 11. Missing components and technical gaps

**Must be resolved before new categories**

1. Separation of new subjects from geography score, levels and the `/levels` response.
2. Confirmation that the web server does not expose `.git` or `backend/.env`.
3. Backend tests as a condition for deployment.
4. Scheduled off-server backups and one tested restore.
5. The personal data decision (section 7.1).

**Needed for the knowledge platform**

6. Topics, topic links, extended content, media and page-level citations.
7. A review screen. Approval is currently a server command with a free-text reviewer name, which does not suit regular content work.
8. An outbox dispatcher. Events are written on every result and, as far as the repository shows, never delivered or cleaned up, so the table only grows.
9. Multilingual questions. Discovery supports translations; questions store one language per row and selection does not filter by language, so adding Georgian rows today would mix languages in one game.

**Quality gaps**

10. Retry-safe answer and completion requests (section 6.5).
11. Server-scored Level 1.
12. Automated browser tests. The docs describe manual scripted checks kept outside the repository.

---

## 12. Proposed future architecture [Recommendation]

Keep one application and one database. Add a knowledge module beside the geography module, and share the engine.

```mermaid
flowchart TB
  APP[Mini App] --> API[Existing Express API]

  subgraph SH["Shared, existing"]
    AUTH[Login and tokens]
    ENGINE[Question engine<br/>sessions, answers, results]
    DISC[Discovery]
  end

  subgraph GEO["Geography, unchanged"]
    LEVELS[Levels 1-5<br/>lifetime score, unlocks]
  end

  subgraph KN["Knowledge module, new"]
    SUBJ[Subjects and categories]
    TOPICS[Topics, links, articles]
    LEARN[Progress, review schedule,<br/>library, Knowledge XP]
  end

  API --> AUTH
  API --> ENGINE
  API --> DISC
  ENGINE --> LEVELS
  ENGINE --> SUBJ
  SUBJ --> TOPICS
  DISC --> TOPICS
  ENGINE --> LEARN

  N8N[n8n content workflow] -->|drafts only| API
  REV[Reviewer screen] -->|approve or reject| API
```

**Principles**

- `/levels` keeps returning exactly the five geography levels. New subjects get `GET /subjects` and reuse `POST /sessions`.
- A *track* on each level row identifies its subject. Geography queries filter on the geography track.
- The answer response stays stable. Optional learning content is a separate request, as Discovery already works.
- A setting switches each new subject on or off, like the existing `DISCOVERY_ENABLED`.
- Avoid microservices, a second database and a new frontend framework. Nothing found in the audit justifies them.

---

## 13. Proposed database extensions (design only)

No SQL was written for or run against the project. All changes are additive unless marked.

### 13.1 Small additions to existing tables

| Table | Addition | Default | Reason |
|---|---|---|---|
| `game_levels` | `track` | `geography` | Separates subjects from Levels 1 to 5 |
| `games` | `counts_for_lifetime_score` | `true` | Keeps current behaviour; new games set `false` |
| `question_bank` | `min_age`, `topic_id` | NULL | Age rating, link to knowledge |
| `discovery_items` | `topic_id` | NULL | Cross-subject relevance |

Level numbers must stay unique and within 1 to 99, so each track can have a block, for example 11 to 19 for History.

**These columns must ship with code that filters on them.** Creating an active new level before the filtering code is live would change existing players' levels permanently.

### 13.2 New tables

| Table | Main fields |
|---|---|
| `subjects` | code, sort order, active |
| `knowledge_categories` | subject, parent category, code |
| `knowledge_topics` | code, category, kind, optional `geo_object_id`, `year_start` and `year_end` (negative for BCE), date precision, min age, verification fields |
| `knowledge_topic_translations` | topic, language, title, summary, article |
| `knowledge_topic_links` | topic A, topic B, relation, source, verification status |
| `question_translations` | question, language, text, option labels, explanation |
| `media_assets` | file or URL, licence, attribution, source page, alt text |
| `question_media`, `topic_media` | links to media |
| `content_citations` | content item, source, exact page URL, claim supported, date checked |
| `content_reviews` | content item, reviewer, decision, note, time |
| `content_jobs` | gap or request, status, model, cost, resulting draft |
| `user_topic_progress` | player, topic, attempts, correct, next review date |
| `user_saved_topics` | player, topic, saved at |
| `knowledge_xp_events` | player, amount, rule, source, unique award key; append-only |

**One non-additive step:** timeline questions require replacing two CHECK constraints on `question_bank` with wider ones. It changes no data, but is worth postponing until the simpler types prove useful.

**Example.** "Great Pyramid of Giza" is one topic, linked to Ancient Egypt, the geography of Egypt, geometry, construction methods, hieroglyphs and heritage. Questions and Discovery items attach to topics, so connections are written once instead of per question.

---

## 14. AI content engine design [Recommendation]

```mermaid
flowchart LR
  GAP[Weekly gap report] --> SEARCH{Approved content<br/>already exists?}
  SEARCH -->|yes| STOP[Use it]
  SEARCH -->|no| SRC[Collect sources]
  SRC --> GEN[AI writes draft<br/>from those sources only]
  GEN --> VAL[Automatic checks]
  VAL -->|fail| REJ[Reject with reason]
  VAL -->|pass| HUM[Human review]
  HUM -->|approve| PUB[(Verified, served)]
  HUM -->|reject| REJ
```

| Stage | Rule |
|---|---|
| Search first | Exact code match, then PostgreSQL text search and similarity. Add semantic search only if this proves insufficient |
| Source collection | Allowed source list per subject. Store the page URL and date |
| Generation | The model receives the sources and returns structured output. Every claim must name a citation |
| Automatic checks | Schema, one correct answer, plausible distractors, duplicates, link availability, banned topics, age rating |
| Fact check | A separate pass compares each claim with its cited text. It can reject a draft, never approve it |
| Human review | Always required. Two reviewers for wars and other contested history |
| Cost control | Monthly limit, per-job cost recorded, small batches |

**Already in place:** draft-only write access, `in_review` status, a constraint that verified content needs a reviewer, and answers derived from verified facts where a fact reference is given.

**To add:** knowledge search and topic endpoints, per-workflow tokens instead of one shared token, job records, and the review screen.

The game never waits for AI and never shows unapproved content. This already holds today and must remain a test.

---

## 15. Migration strategy

1. **Baseline.** Confirm the live version, applied migrations and data volume with the project's read-only health check. Take a backup and test restoring it elsewhere.
2. **Staging.** Run the same migrations on a restored copy.
3. **Expand.** Add nullable columns, defaults and new tables. The old code keeps working.
4. **Deploy code** that filters by track, with all new subjects switched off. Compare `/levels`, `/me` and scores before and after for the same players.
5. **Import content** as drafts, review it, then approve.
6. **Enable** one subject for administrators, then for everyone.

| Change | Rollback |
|---|---|
| New subject | Switch off its setting; results remain |
| Code release | Redeploy the previous commit |
| New tables and columns | Leave in place; old code ignores them |
| Content | Mark inactive; never delete |
| Data damage | Restore from backup; results since the backup would be lost, so test beforehand |

**Compatibility tests to add:** existing API responses unchanged; lifetime score and level unchanged after playing a new subject; old results unchanged; the old Mini App page still works against the new API.

---

## 16. Technical risks and dependencies

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| New games alter geography progress | Certain if not handled | High | Section 13.1 before any new level row |
| Repository or secrets reachable through the web server | Unknown | High | Check now (section 18); move the web root to a folder with public files only |
| Broken release reaches players | Medium | High | Tests before deploy, staging |
| Data loss | Low | High | Scheduled off-server backups, restore test |
| Wrong AI-generated facts | High without review | High | Section 14 |
| Content volume exceeds review capacity | High | Medium | One category at a time, weekly review limit |
| Sensitive or disputed history | Medium | High | Editorial rules and two reviewers before the Wars category |
| External n8n queries break on schema change | Unknown | Medium | Read-only database views as a stable contract |
| Young players' data | Medium | High | Store less, rate content by age rather than asking for age, seek legal advice |
| Image licences | Medium | Medium | Keep the existing attribution constraint; host copies where licences allow |
| Single HTML template keeps growing | Medium | Medium | Split the source files and join them at build time; output stays one file |

**Dependencies:** Telegram Mini App platform, GitHub Actions, one VPS, Wikimedia images, Natural Earth map data, n8n, a future AI provider.

---

## 17. Recommended development phases

Each phase can be released and tested separately. Content review capacity, not programming, is likely to set the pace.

| Phase | Content | Done when |
|---|---|---|
| **2. Safety** | Web root check, tests before deploy, scheduled backups and restore test, privacy decision, retry-safe requests | A failing test blocks a deploy; a backup has been restored |
| **3. Separation** | Tracks, lifetime score flag, `GET /subjects`, category screen; all new subjects off | Existing players see no difference; compatibility tests pass |
| **4. First category** | World Heritage or Architecture: topics, images, citations, at least 60 reviewed questions | One category is live and can be switched off |
| **5. Learning layer** | Topic pages, related topics, saved items, Level 1 explanations, statistics screen | A player can move from an answer to related topics |
| **6. Content engine** | Review screen, knowledge search, n8n drafting, gap report, outbox dispatcher | Drafts arrive with citations and nothing publishes itself |
| **7. Personalisation** | Knowledge XP, weak subjects, spaced repetition | XP has no effect on the game score |
| **8. Expansion** | Remaining categories, timeline questions, Georgian content, Wars category last | Editorial rules approved |

**Why World Heritage or Architecture first:** both use the existing map, rely on existing question types and raise fewer disputes than wars or "who invented it first".

---

## 18. Open questions and unknowns

### Decisions for the owner

1. Should new subjects count towards the geography lifetime score? *Recommended: no.*
2. Should the nickname-only decision now be implemented, and existing names removed? This changes stored player data and needs explicit approval.
3. Which category comes first?
4. Is Georgian needed at the launch of the first category? If so, question translations move to Phase 4.
5. Who reviews content, and how many items per week?
6. What is the intended minimum age?
7. Which AI provider, and what monthly limit?
8. Should the web game be connected, kept separate, or retired after its capitals and border modes are moved?

### Could not be verified

| Unknown | How to resolve |
|---|---|
| Live database contents, size, applied migrations | `bash backend/scripts/repair.sh --check` on the server (read-only) |
| Live app version | Compare the served page with the repository |
| Exposure of `.git` and `.env` | See the commands below |
| Nginx configuration, limits, TLS | Review the server configuration |
| Scheduled backups outside the repository | Check cron, systemd timers and the VPS provider |
| n8n workflows, bot messages, webhook, database role | Export the workflows without credentials |
| GitHub branch protection and workflow history | GitHub settings; not accessed |
| Real traffic, player count, error rates | Server logs and database |

Both commands should print 403 or 404. They request headers only, so no secret is displayed:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -I https://geoaigames.joocha.com/.git/HEAD
curl -s -o /dev/null -w '%{http_code}\n' -I https://geoaigames.joocha.com/backend/.env
```

If the second returns 200, block access first, then replace the bot token, session secret, internal token and database password.

---

## Appendix A. What was inspected

| Area | Depth |
|---|---|
| `backend/src/` | Read in full |
| `backend/prisma/` | Schema and seed/scoring migrations read in full; tables, indexes and constraints of the other migrations extracted; parts of the health check |
| `backend/content/` | Counted and analysed by script, samples read; facts were **not** individually checked |
| `backend/scripts/` | Content, review and environment scripts read in full; repair script almost in full; level grant and Prisma wrapper in part or by search |
| `backend/test/` | All run; harness and part of the level tests read |
| `tools/telegram-template.html` | All JavaScript reviewed (very long lines were cut); CSS not reviewed |
| `tools/web-template.html` | Game logic and data reviewed; the map data was not |
| `.github/workflows/`, service file, `.env.example`, `.gitignore` | Read in full |
| `docs/`, `backend/docs/`, `CLAUDE.md`, READMEs | Architecture, roadmap, design, development, discovery, engine and changelog read wholly or largely; API reference, scoring, sources, schema and release documents only searched |
| `docs-site/` | Configuration, privacy page, tests and validation; generator code not reviewed |
| Git | History, branches, tags, secret pattern scan |

## Appendix B. How tests were run, and confirmation of no changes

- The project folder was mounted **read-only** for the whole analysis. This report is the only file written, after separate permission for `docs/`.
- Tests ran in a temporary clone outside the project. Locked dependencies were installed **in that clone only**, before the detailed audit brief arrived; nothing was installed in the project.
- Statements marked "tested" came from a throwaway script in that clone, using an in-memory database and invented players.
- Results: backend 120 of 120 passed; docs-site 11 of 11 passed; content check passed; documentation validation reported 0 errors.
- After the analysis and before this report was saved, `git status` in the project was clean and `HEAD` was still `276c113`.
- No production database was accessed, no deployment was started, and nothing was committed or pushed. Three read-only requests to the public site were attempted and blocked by the audit environment, so nothing about the live site is confirmed.
