# GeoAIGames (Atlas Quest)

A geography game that makes the world interesting for young players. Since v2.0.0 it has five levels: **Atlas Explorer** (the original Atlas Quest), **Hydro**, **Earth**, **Resource** and **Master Explorer**, with ×1–×5 point multipliers, progressive unlocking and a backend question engine. Since v2.4.0, every round can end with **Discoveries**: short, sourced extras about what the round was about, on the map or as cards. **Developers and AI sessions: start with [CLAUDE.md](CLAUDE.md) and [docs/](docs/).** The games run in the browser, with a world map built into each page. Inside Telegram, the Mini App also signs the player in through the backend API, which saves their profile, game sessions and results. Without the API it still works and keeps scores on the device.

## What's here

| Path | What it is |
|---|---|
| `index.html` | **Telegram Mini App** (generated from `tools/telegram-template.html`, don't edit by hand). Level Selection with five levels; Level 1 is Atlas Quest (find and name countries, Easy/Hard), levels 2–5 are served by the backend question engine. |
| `layers/` | Lazy-loaded map layers (Natural Earth): rivers and lakes (`tools/build-layers.js`); terrain, roads, regions and cities (`tools/build-geo-layers.js`). |
| `docs/` | Product, game design, architecture, database, question engine, scoring, data sources, API, development guide, roadmap, changelog, documentation and release process ([docs/README.md](docs/README.md)). |
| `docs-site/` | **Public documentation website** (`https://docs.geoaigames.joocha.com/`): versioned Markdown per release, static site generator, validation and publishing. See [docs-site/README.md](docs-site/README.md). |
| `web/index.html` | **Full web game** with five expeditions: Countries, Capitals & big cities, Rivers/lakes/seas, Mountains & relief, and Border journey. |
| `tools/` | Build scripts: `build-app` (template → `index.html`), `build-map`, `fetch-layers`, `build-layers`. |
| `backend/` | Node.js API (Express, `127.0.0.1:3020`) for Telegram login, player profiles, game sessions and results. It runs as a systemd service behind Nginx. See [backend/README.md](backend/README.md). The PostgreSQL schema is described in [backend/docs/database.md](backend/docs/database.md). The games still work without it. |

## Play it

Open either HTML file in a browser. To host it for free with **GitHub Pages**:

1. Go to **Settings → Pages**.
2. Set the source to **Deploy from a branch**, choose `main` and `/ (root)`, then save.
3. After about a minute the games are live at:
   - `https://<user>.github.io/<repo>/` (Telegram version)
   - `https://<user>.github.io/<repo>/web/` (full game)

## Put it on Telegram

1. In Telegram, message **@BotFather** and send `/newbot` to create a bot.
2. Send `/newapp`, choose your bot, set the short name `play`, and paste your GitHub Pages link.
3. In `index.html`, replace `YOUR_BOT_USERNAME` in `GAME_LINK` with your bot's username, then commit.
4. To save players' progress, host `index.html` on the same domain as the API (Nginx proxies `/api/`). Set `TELEGRAM_BOT_TOKEN`, `SESSION_SECRET` and `DATABASE_URL` in `backend/.env`. Inside Telegram the game opens only after the API has signed the player in (`REQUIRE_LOGIN` in `index.html`). See [backend/README.md](backend/README.md#api). `API_BASE` in `index.html` sets where the app looks for the API.

Players open `t.me/<your_bot>/play`. The same link works in a normal browser, so it can be shared in WhatsApp too.

## Rebuilding the map data

The map comes from [Natural Earth](https://www.naturalearthdata.com/) via the `world-atlas` package (public domain).

```bash
cd tools
npm install
npm run build-map        # writes map.json
npm run build-app        # embeds it into ../index.html (keeps the bot username)
npm run fetch-layers && npm run build-layers   # river and lake layers (Natural Earth 1:50m)
npm run build-geo-layers                        # terrain, roads, regions, cities (Natural Earth 1:10m/1:50m)
```

`build-app` without `map.json` reuses the map already embedded in `index.html`, so template-only changes need no download. The Web Game template (`tools/web-template.html`) still takes `map.json` by hand in place of `/*MAPDATA*/`.
