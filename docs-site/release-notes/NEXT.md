# Release notes for the next version

<!--
Developers and AI coding agents: add one "- " line per change while you work,
under the matching heading. Write for players, in plain English. Describe
what changed in the game, not which files changed. Only list changes that
are implemented and tested.

"docs generate" copies these notes into the new version's What's New page
and adds the evidence it finds in the code. "docs freeze" archives this file
(release-notes/archive/) and resets it from TEMPLATE.md.

Leave a section empty if nothing changed; the generator will ask the
reviewer to confirm it. "Notes for Documentation" is not published: use it
to point the documentation reviewer at pages that need updating.
-->

## New Features

- New tour: World Heritage, shown as "მსოფლიო მემკვიდრეობა (UNESCO)". 81 questions about cultural, natural and mixed World Heritage sites, including the four sites in Georgia. It is open to everyone from the start. After every answer you also get a "Did you know?" fact and a link to the UNESCO page. The tour has its own best score; its points don't unlock levels.
- New map layers: Terrain / Mountains (shaded relief and mountain peaks), Roads, Regions (states and provinces) and Cities. More detail appears as you zoom in: capitals and big cities first, smaller places later; highways before other roads. Names of cities, regions and peaks appear after you answer the round, so the map never gives the answer away. Map data: Natural Earth.
- Discoveries: after you answer a round, in every level, the game can show up to five short, sourced extras about what the round was about. Places appear as purple diamonds on the map; everything also appears as "✦ Discover" buttons under Next. Tap one to see a picture, a short description, a "Did you know?" fact, the source and a "Read more" link.

## Improvements

- Map layers load faster on slow connections: smaller places and finer boundaries download only when you zoom in, and a spinner shows while a layer is loading. If a layer can't load, the game tells you and everything else keeps working.
- Map Layers: in Levels 2–5, one "Map Layers" button at the top right of the map replaces the separate Rivers and Lakes buttons. It opens a small list where you can switch layers on or off, several at once: Rivers, Lakes, Terrain / Mountains, Roads, Regions and Cities. Layers never change your answers or points.
- "📍 Show on map" in a Discovery moves the map to the place. Telegram's Back button closes an open Discovery before it leaves the game.
- Discoveries you haven't seen yet are preferred, and the same Discovery isn't shown twice in one game.

## Bug Fixes

- None.

## Technical Updates

- Discoveries never change points, answers, rounds or results. If none are available, or they can't be loaded, the game continues exactly as before.
- 59 Discoveries in this version, written only from facts the game already uses, with freely licensed pictures and their credits.

## Breaking Changes

- None.

## Known Issues

- Discoveries are in English only.
- Discoveries are shown only when you play inside Telegram and are signed in.
- Map layer names are in English. Roads show highways and main roads only. The smallest places and roads appear only on larger screens, where you can zoom in further.

## Notes for Documentation

- World Heritage tour: game-overview, levels-guide (a tour is not a level), scoring-system and user-statistics (tour points are outside the lifetime score), game-features (fun fact, Read more), faq.
- Map Layers panel replaces the Rivers/Lakes buttons (Levels 2–5) and now has six working layers (no "Soon" rows): game-features and levels-guide in the 2.4.0 draft are updated; check whats-new and faq (names appear only after answering; map data from Natural Earth) when generating.
- New public page needed: Discoveries (what they are, map vs cards, no points, links and pictures, history).
- game-features (new feature; remove nothing), game-rules (Discoveries don't affect rounds or points), faq, privacy-and-security (we store which Discoveries you saw/opened; pictures load from Wikimedia Commons; Read more opens outside the game), whats-new.
- Developer reference: docs/DISCOVERY_SYSTEM.md.
