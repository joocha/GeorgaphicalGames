# Discovery System

Status: ✅ implemented and tested in v2.4.0 (Level 1 and Levels 2–5). Legend as in [GAME_DESIGN.md](GAME_DESIGN.md).

After a player answers a round, the game shows a few **Discoveries**: short, sourced, educational extras related to the round (a lake, a mine, an ocean current, a mineral statistic...). Items with a real location appear as small markers on the map; the others appear as cards. Tapping either opens a sheet with an image, a description, a "Did you know?" fact, the source and a link.

Discovery is a **shared platform capability**. One engine, one API endpoint and one client module serve every game. A game only describes what the round was about; it never contains Discovery logic of its own.

Discovery never awards or deducts points, never changes an answer, a timer, a round or a result, and never blocks the game. If it fails or has nothing to show, the game continues exactly as before.

## 1. Components

```mermaid
flowchart LR
  subgraph Client["index.html (Mini App)"]
    L1[Level 1 settle()] -->|context: country| DM[Discovery module]
    EQ[Levels 2-5 submitEQ()] -->|sessionId + round| DM
    DM -->|markers| MAP[makeMap().discover()]
    DM -->|chips + sheet| UI[bottom panel]
  end
  DM -->|POST /api/discoveries| API[app.js]
  DM -.->|POST /api/discoveries/:id/open| API
  API --> SVC[services/discovery.js<br/>context, candidates, history]
  SVC --> ENG[engine/discovery.js<br/>relevance, selection, presentation]
  SVC --> PG[(discovery_items<br/>discovery_item_translations<br/>discovery_views)]
  FILES[backend/content/discovery/*.json] -->|content:check / content:import| PG
  N8N[n8n / AI] -->|POST /api/internal/discovery-drafts| PG
```

| Part | File | Responsibility |
|---|---|---|
| Engine (pure, no I/O) | `backend/src/engine/discovery.js` | relevance score, selection, history ranking, coordinates check, translation fallback, client view, sanitizing client contexts |
| Service | `backend/src/services/discovery.js` | builds the round context (server-side for the question engine), loads candidates and history, records views and opens |
| Routes | `backend/src/app.js` | `POST /api/discoveries`, `POST /api/discoveries/:id/open`, `POST /api/internal/discovery-drafts` |
| Content pipeline | `backend/src/content/build.js`, `import.js` | validates and imports `backend/content/discovery/*.json` |
| AI drafts | `backend/src/services/internal.js` (`createDiscoveryDraft`) | stores validated AI drafts as `in_review` |
| Review CLI | `backend/scripts/discoveries.js` (`npm run discoveries`) | list, show, approve, reject |
| Client | `tools/telegram-template.html` → `index.html` | `Discovery` module (chips, sheet, links), `makeMap().discover()` markers |
| Schema | `backend/prisma/schema.prisma`, migration `20261128000000_v2_4_discovery` | three new tables |

## 2. Discovery Engine responsibilities

The engine receives a **context** that describes the round, never the game:

```js
// backend/src/engine/discovery.js
context = {
  subject: 'geography',          // only items of this subject are eligible
  level: 'hydro',                // items restricted to levels must list it
  difficulty: 2,                 // items much harder than the round rank lower
  questionCode: 'hydro.lake.baikal.deepest',
  objects: ['lake_baikal'],      // geo_objects codes the round is about
  relatedObjects: [],            // linked by verified geo_object_links (filled by the service)
  countries: ['Russia'],         // map names of the countries in the answer
  topics: ['lakes'],             // question category / subcategory
  sessionId: '…',                // items already shown in this session are excluded
}
```

It returns at most `limit` items (default 5, maximum 7), decides each item's presentation (`map` or `card`) from its content, and builds the client view. It has no game-specific presentation or scoring logic.

## 3. Lifecycle and data flow

```mermaid
sequenceDiagram
  participant C as Mini App
  participant A as API
  participant D as PostgreSQL
  C->>A: POST /sessions/:id/answers {round, answer}   (unchanged)
  A-->>C: points, correct answer, explanation          (unchanged)
  C->>C: render the reveal and the Next button
  C->>A: POST /discoveries {sessionId, round}          (not awaited by the game)
  A->>D: session belongs to the player? round answered?
  A->>D: question → objects, countries, topics; linked objects
  A->>D: candidates (array overlap, GIN indexes) + this player's history
  A->>A: engine: relevance → ranking → up to 5
  A->>D: upsert discovery_views (one row per player and item)
  A-->>C: {enabled, items:[...]}
  C->>C: markers on the map, chips under Next
  C-->>A: POST /discoveries/:id/open (when a sheet is opened)
```

Order: **Question → answer validation → existing game logic (score, reveal) → Discovery selection → Discovery presentation → Next**. The request starts only after the reveal is on screen, and the Next button is never moved or disabled by it.

- **Question engine (Levels 2–5):** the client sends `{sessionId, round}`. The server derives the context from the answered round: the question's `map_object_id` object, the objects in `fact_ref`, the correct answer's labels that are verified objects or countries, the category and subcategory. A round that is not answered yet returns `409 round_not_answered`, so Discovery can never reveal an answer early.
- **Client-run games (Level 1):** the client already knows the answer, so it sends `{sessionId, round, context:{countries:[...], topics:[...]}}`. The session fixes the game, level and subject; the client context is sanitized (`clientContext()`: codes and names only, at most 20 of each).
- Asking again for the same session and round returns the same items and records nothing new.

## 4. Database

Migration `20261128000000_v2_4_discovery` (purely additive). Details and constraints: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md#discovery-tables-v240).

```mermaid
erDiagram
    discovery_items ||--o{ discovery_item_translations : "text per language"
    discovery_items ||--o{ discovery_views : "shown to"
    users ||--o{ discovery_views : "history"
    geo_objects ||--o{ discovery_items : "geo_object_id (location)"
    data_sources ||--o{ discovery_items : "source"
    game_sessions ||--o{ discovery_views : "last_session_id"
    question_bank ||--o{ discovery_views : "last_question_id"
```

| Table | Owner | Purpose |
|---|---|---|
| `discovery_items` | content editors | the item: `code`, `subject`, `category`, `content_type`, location (`lat`/`lon`, from `geo_object_id`), relevance links (`object_codes`, `country_names`, `topics`, `question_codes`, `level_codes`), `difficulty`, image with attribution and licence, `reference_url`, source and year, `metadata`, `is_active`, `verification_status`, `origin`, review fields, `version`, `content_hash` |
| `discovery_item_translations` | content editors | `title`, `summary`, `fact`, `image_alt` per BCP 47 language; English is required |
| `discovery_views` | the player | one row per player and item: first/last shown, times shown, last opened, times opened, context of the last showing (session, round, level, question) |

Subjects, categories and content types are **codes**, not enums: a new subject (chemistry, physics, history...) needs content, not a migration.

## 5. Geographic and non-geographic content

| Item | Has a location? | Presentation |
|---|---|---|
| Lake Baikal, Mount Everest, Suez Canal, Jwaneng mine | yes: the verified coordinates of its `object` | marker on the map + chip 📍 |
| Danube, Nile (rivers) | no single point (line geometry only) | card 💡 |
| Gulf Stream, Köppen BWh, copper production 2024 | no meaningful location | card 💡 |

Rules:
- **Coordinates are never invented.** They come from the verified `geo_objects` row named in `object`, or from an explicit `location` that names its source. Everything else is a card. The database enforces "both coordinates in range, or neither" (`discovery_items_location_valid`), and the client view drops invalid ones (`validCoordinates()`).
- The presentation is decided by the content (`presentationOf()`), never by the game.

## 6. Selection algorithm

`selectDiscoveries({candidates, context, history, limit})` in `engine/discovery.js`.

1. **Candidates** (SQL): `verified`, active, the context's subject, and at least one overlap of `object_codes` (objects + related objects), `country_names`, `topics` or `question_codes` (GIN indexes), at most 500.
2. **Relevance** of each item (`relevance()`), 0 = not related:

   | Link | Points |
   |---|---|
   | the item lists the question's code | 6 |
   | shares an object with the round | 4 |
   | otherwise, an object linked to the round's objects | 2 |
   | shares a country, round about ≤ 3 countries | 2 |
   | shares a country, round about > 3 countries | 1, and never enough on its own |
   | shares a topic (category) | 1 |

   Another subject, or a `level_codes` list without the current level, gives 0. An item without any qualifying link is never shown, even if slots are free.
3. **History:** items already shown **in this session** are excluded. Items seen before rank `1.5` lower, so new items come first, but a strongly related seen item still beats a loosely related new one. Among seen items, the oldest comes first.
4. **Difficulty:** an item more than one step harder than the round ranks `1` lower.
5. **Randomness:** candidates are shuffled first and sorted stably, so equally ranked items appear in random order.
6. Take up to `limit` (default 5, 1–7 allowed). Duplicates are impossible (ids are de-duplicated). Fewer related items → fewer shown; none → `items: []`.

The specification asked for "2–7 items" and, elsewhere, "up to 5". Both hold: the default is 5, the limit is 7, and the engine never pads with unrelated items, so a round with only one related item shows one.

## 7. User history

- Stored in `discovery_views`, keyed by `(user_id, item_id)`: no duplicate rows; counters and timestamps are updated instead.
- Written in the same transaction as the selection. "Opened" is recorded by `POST /discoveries/:id/open`, which only updates a row that already exists **for the calling player** (anything else is 404), so nobody can write or probe another player's history.
- Read only for the authenticated player; no endpoint returns history. Deleting a user deletes their history (cascade). A deleted session or question sets the context columns to NULL.

## 8. Content management and validation

### Files

`backend/content/discovery/<subject>.json` (one or more files):

```json
{
  "subject": "geography",
  "status": "verified",
  "reviewedBy": "seed:v2.4.0",
  "reviewNote": "How and when the facts were checked.",
  "items": [
    {
      "code": "geo.lake_baikal",
      "category": "nature",
      "type": "place",
      "object": "lake_baikal",
      "topics": ["lakes"],
      "source": "wikipedia",
      "reference": "https://en.wikipedia.org/wiki/Lake_Baikal",
      "image": { "url": "https://…/500px-….jpg", "attribution": "Author, via Wikimedia Commons", "license": "Public domain", "sourceUrl": "https://commons.wikimedia.org/wiki/File:…" },
      "text": { "en": { "title": "Lake Baikal", "summary": "…", "fact": "…" } }
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `code` | yes | stable id `[a-z0-9][a-z0-9_.-]*`; AI drafts start with `ai.` |
| `category`, `type` | yes | codes (`nature`, `technology`, `resources`, `oceans`, `climate`... / `place`, `concept`, `statistic`, `element`, `person`, `event`...) |
| `object` / `objects` | no | verified `geo_objects` codes. `object` also gives the location (if it has coordinates) and its verified country relations are added to `countries` |
| `countries`, `topics`, `questions`, `levels` | no | further relevance links (at least one link of any kind is required). `levels` restricts the item to those levels |
| `location` | no | `{lat, lon, source}` for a real place without a `geo_objects` row; `false` to show an object's item as a card |
| `difficulty` | no | 1–3, default 1 |
| `source`, `year` | yes / no | `sources.json` code, data year |
| `statistic` | for `type: statistic` | `{metric: mine_production \| reserves \| identified_resources, year}`, as everywhere in the project |
| `reference` | no | https link for "Read more" |
| `image` | no | https `url`, `attribution` and `license` required, `sourceUrl` (file page) recommended |
| `text` | yes | per language: `title` (≤ 120), `summary` (≤ 400), `fact` (≤ 500), `imageAlt`. `en` is required |
| `active`, `status`, `origin`, `metadata` | no | as for questions |

`npm run content:check` validates everything and prints warnings (e.g. a link to a question code that isn't in the files). `npm run content:import` upserts by `code`: a changed item gets `version + 1`; translations follow the file (a removed language is removed, so unreviewed text is never shown); nothing else is deleted. Retire an item with `"active": false`.

### Rules for facts, images and links

- Every sentence must restate a fact that is verified in the knowledge base or checked against the named source, exactly like questions ([GEOGRAPHIC_DATA_SOURCES.md](GEOGRAPHIC_DATA_SOURCES.md)). Statistics name their type and year.
- Images: only freely licensed files (CC0, public domain, CC BY, CC BY-SA) with a named author, stored with attribution, licence and the file page. The client shows the credit and links to the file page. The v2.4.0 seed images are Wikimedia Commons thumbnails whose licence was read from the Commons API.
- Links must be https; the database rejects anything else.

### AI assistance

n8n (or any internal automation) may propose items through `POST /api/internal/discovery-drafts` ([API_REFERENCE.md](API_REFERENCE.md#internal-api-n8n)). Drafts are validated by the same code as curated files (known objects, countries, sources; coordinates only from a verified object or a named source; image rights; https links), stored as `in_review`, `origin = ai_generated`, and **never shown** until a person approves them:

```bash
npm run discoveries -- list --status in_review
npm run discoveries -- show ai.geo.example
npm run discoveries -- approve ai.geo.example --by "Reviewer Name" --note "facts checked against …"
npm run discoveries -- reject  ai.geo.example --by "Reviewer Name" --note "why"
```

## 9. Localization

There was no localization framework before v2.4.0 (the game is English; `question_bank.language` is reserved). Discovery adds the data model for it without a framework:
- one `discovery_item_translations` row per item and language;
- the language is `language` from the request, else the player's Telegram language (`user_profiles.locale`), else English;
- fallback: exact tag → base language (`pt-BR` → `pt`) → English → any; the response says which `language` was used;
- category names: `CATEGORY_LABELS` in `engine/discovery.js` (English today; unknown codes are shown capitalized).

To add a language: add `text.<tag>` to the items, run `content:check` and `content:import`. No code change.

## 10. Frontend integration

`index.html` (source `tools/telegram-template.html`):

```js
// Any game, after it has shown the answer:
Discovery.show({ sessionId, round, map: gameMap, host: $("bottom") });            // question engine
Discovery.show({ sessionId, round, map: gameMap, host: $("bottom"),               // client-run game
                 context: { countries: [q.n], topics: ["countries"] } });
Discovery.clear();   // at the start of every round (cancels a late response, closes the sheet)
Discovery.close();   // returns true if a sheet was open (Telegram Back uses it)
```

- `makeMap().discover(items, onOpen)` draws a diamond (`--disc` purple) per map item in its own layer **under** the game's markers and labels; `clear()` removes them with everything else. Markers keep the same screen size at every zoom (~18×22 px, ~42 px touch target), are focusable (Enter/Space), and a drag that starts on a marker pans the map without opening it.
- Chips under the Next button list every item (📍 map, 💡 card), so small markers are never the only way in.
- The sheet: image (loaded only when opened; a broken image collapses to an icon), category, title, summary, "Did you know?" fact, "📍 Show on map", "Read more ↗" (Telegram `openLink`, outside the game), source and image credit. Closes with ✕, a tap outside, Escape or Telegram Back.
- `DISCOVERY = true` in the template is a client switch. Offline play (no login) shows no Discoveries.

## 11. Performance and reliability

- Nothing is loaded at start-up; one small request per answered round, only when signed in, never awaited by the game.
- Candidates come from one indexed query (GIN on the four link arrays, B-tree on subject/status/active); history from one query by primary key; the selected items' texts from one query.
- Images are loaded only when a sheet opens, from Wikimedia's CDN, with `referrerpolicy="no-referrer"`.
- A late response for an earlier round is discarded (sequence number); any error is logged to the console and ignored.
- Switches: `DISCOVERY_ENABLED=false` (server environment) → `{enabled:false, items:[]}`; `game_modes.config.discovery.enabled = false` → off for one game mode; `DISCOVERY = false` in the template → no requests.

## 12. Testing

`cd backend && npm test` runs `test/discovery.test.js` (33 tests): engine (limits, duplicates, relevance, subjects, history, randomness, difficulty, coordinates, translations, presentation, fact references, client contexts), content validation (seed content, invented locations, image rights, links, statistics, reviewers), the API end to end on PGlite (both game kinds, nothing before the answer, unchanged answer responses and results, idempotence, privacy, fallbacks, inactive/unpublished items, switches, a new game with another subject, database constraints, AI drafts), and the v2.3 → v2.4 upgrade (existing rows byte-identical).

UI: rebuild `index.html` and run a browser check ([DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md#browser-check)). The v2.4.0 check is listed in the changelog.

## 13. Developer integration guide

Discovery is part of the standard checklist for every new game, level, round, question type and subject. In every case you **describe the round**; you never write selection or presentation code.

### A new level of the question engine
Nothing to do in code. Its questions' objects, answers and categories are the context. Add Discovery items whose `topics` include the new level's category codes (or whose `objects` are the objects its questions use). Optional: restrict items with `"levels": ["<level code>"]`.

### A new round or question in an existing level
Nothing to do. If a question is about something with no `object`, either give the question an `object`, or link items to it explicitly:
```json
{ "code": "geo.gulf_stream", "questions": ["hydro.current.gulf_stream.warm"], … }
```

### A new question type
Nothing to do if it uses an existing answer mode. If it adds an answer mode, extend the label extraction in `roundContext()` (`services/discovery.js`) so the correct answer's labels reach the context, and add a test like "question engine: … related items after it" in `test/discovery.test.js`.

### A new game (client-run)
1. Catalog rows (`games`, `game_modes`) as usual. If it is not geography, declare its subject in the mode config: `{"discovery": {"subject": "chemistry"}}` (or `{"enabled": false}` to switch Discovery off for it).
2. In the client, after showing each answer:
```js
Discovery.clear();                                    // when a round starts
// … after the answer is shown:
Discovery.show({ sessionId, round: i, map: myMap /* or null */, host: answerPanel,
  context: { objects: ["gold"], topics: ["gold"], countries: [] } });
```
3. Add items for the subject in `backend/content/discovery/<subject>.json` (`"subject": "chemistry"`). Items without a location are cards, so a game without a map works unchanged (`map: null`).

The test "a new game only declares its subject; the same engine serves it" does exactly this.

### A new game on the question engine
Same as a new level: give its mode `config.engine = "question_engine"` and, if needed, `config.discovery.subject`. The client calls `Discovery.show({sessionId, round, map, host})` after each answer.

### A new subject
Content only: a new file `backend/content/discovery/<subject>.json` with `"subject": "<code>"`, items linked by `topics` (and `objects` if the knowledge base has them), sources in `sources.json`, then `content:check`, tests, review, `content:import`. Add category labels to `CATEGORY_LABELS` if new categories need nicer names.

### Checklist
- [ ] The round's context reaches Discovery (question engine: automatic; client-run: `context`).
- [ ] `Discovery.clear()` at round start, `Discovery.show()` after the answer is shown.
- [ ] Items exist for the new topics/objects/subject, with sources, verified facts, licensed images, English text.
- [ ] `npm run content:check`, `npm test`, browser check.
- [ ] Docs: this page if behaviour changed; release notes in `docs-site/release-notes/NEXT.md`.

## 14. Known limitations

- 59 seed items (35 on the map), geography only; 6 have no image (no free licence with a named author was available, or the Wikipedia lead image did not show the subject).
- English text only; the model and fallback for other languages are ready.
- Rivers and other line/area objects are cards: highlighting their geometry from a Discovery item is not implemented.
- The Web Game (`web/index.html`) is not integrated; it stays as it is.
- Images come from Wikimedia's servers, which therefore see the player's IP address when a sheet with an image is opened (stated in the public privacy page).
- No screen lists a player's past Discoveries yet.

## Decisions

- **2026-11-28: Discovery as a separate request after the reveal, not part of the answer response.** *Previous:* none. *New:* `POST /api/discoveries` after the answer is shown. *Reason:* the answer path (validation, scoring, response) stays byte-identical, and a Discovery failure can never affect a round. *Implication:* one extra request per round; the client discards late responses.
- **2026-11-28: relevance links as indexed arrays on the item, not a link table.** *Previous:* none. *New:* `object_codes`, `country_names`, `topics`, `question_codes`, `level_codes` (`text[]` with GIN indexes), checked by the content validator. *Reason:* one indexed query finds candidates; the links are content, imported and versioned with the item. *Implication:* no foreign keys on the codes; a stale link simply never matches (`content:check` warns).
- **2026-11-28: locations only from verified objects or a named source.** Concepts and line/area objects are cards. Inventing a point for a river or a concept would be an unverified fact.
- **2026-11-28: one history row per player and item.** Counts and last context instead of an event log: enough for variety and idempotence, small, and never growing per round.
