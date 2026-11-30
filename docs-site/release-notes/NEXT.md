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

- Discoveries: after you answer a round, in every level, the game can show up to five short, sourced extras about what the round was about. Places appear as purple diamonds on the map; everything also appears as "✦ Discover" buttons under Next. Tap one to see a picture, a short description, a "Did you know?" fact, the source and a "Read more" link.

## Improvements

- Map Layers: in Levels 2–5, one "Map Layers" button at the top right of the map replaces the separate Rivers and Lakes buttons. It opens a small list where you can switch Rivers and Lakes on or off, together or separately. Terrain / Mountains, Roads, Regions and Cities are listed as "Soon" and can't be switched on yet. Layers never change your answers or points.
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

## Notes for Documentation

- Map Layers panel replaces the Rivers/Lakes buttons (Levels 2–5): game-features and levels-guide in the 2.4.0 draft are updated; check whats-new when generating. Don't present the "Soon" layers as available.
- New public page needed: Discoveries (what they are, map vs cards, no points, links and pictures, history).
- game-features (new feature; remove nothing), game-rules (Discoveries don't affect rounds or points), faq, privacy-and-security (we store which Discoveries you saw/opened; pictures load from Wikimedia Commons; Read more opens outside the game), whats-new.
- Developer reference: docs/DISCOVERY_SYSTEM.md.
