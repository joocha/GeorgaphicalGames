# Geography Game API

The Express backend for GeoAIGames (Atlas Quest and the five-level platform). **The full documentation is in [../docs/](../docs/)**: API in [API_REFERENCE.md](../docs/API_REFERENCE.md), schema in [DATABASE_SCHEMA.md](../docs/DATABASE_SCHEMA.md), setup and deployment in [DEVELOPMENT_GUIDE.md](../docs/DEVELOPMENT_GUIDE.md). This file keeps the v1 server and production details. It listens **only on `127.0.0.1:3020`**, and Nginx is the public entry point for `/api/`. In production it runs as a native **systemd** service and writes its logs to the systemd journal. It doesn't use any third-party process manager.

## Architecture

```
Browser / Telegram ──HTTPS──▶ Nginx ──┬── /          static frontend (unchanged)
                                      └── /api/  ──▶ 127.0.0.1:3020  Node.js (systemd)
                                                         │
                                                         └──▶ PostgreSQL (local)
```

| Path | Purpose |
|---|---|
| `src/server.js` | Entry point: starts the HTTP server and shuts down cleanly on SIGINT/SIGTERM |
| `src/app.js` | Express app; all routes are mounted under `/api` |
| `src/config.js` | Reads the environment and refuses to start on a non-loopback host |
| `src/db.js` | PostgreSQL connection pool (node-postgres) and transaction helper |
| `src/auth/` | Telegram `initData` verification and API access tokens |
| `src/services/` | Player login/registration, game sessions (client-run and question engine), levels and progression, statistics, Discovery (v2.4.0), internal n8n API |
| `src/engine/` | Pure logic: question types, answer validation, scoring, presentation, Discovery selection |
| `src/content/`, `content/` | Content pipeline and the reviewed facts, questions and Discovery items it imports |
| `scripts/` | CLIs: `content.js` (check/import), `questions.js` and `discoveries.js` (review), `admin-unlock.js` |
| `test/` | Unit, content and end-to-end tests against the real migrations (PGlite), `npm test` |
| `.env.example` | Environment template |
| `deployment/geography-game-api.service.example` | Example systemd unit (not installed automatically) |
| `prisma/` | PostgreSQL schema, migrations and constraint checks (Prisma 7) |
| `docs/database.md` | Database design: ER diagram, tables, relationships, indexes, constraints |

Health check: `GET /api/health` returns `{"status":"ok","uptime":<seconds>}`.

## API

How the Telegram Mini App (`index.html`) uses it:

1. **Launch.** The app shows a sign-in screen and sends `Telegram.WebApp.initData` to `POST /api/auth/telegram`. The API checks Telegram's signature with `TELEGRAM_BOT_TOKEN` and that `auth_date` is no older than `TELEGRAM_AUTH_MAX_AGE` seconds (default 300). It reads the Telegram user ID only from the verified data, never from `initDataUnsafe` or other request fields. On first launch it registers the player (`users`, `user_profiles`, `auth_identities`) in one transaction. On every launch it refreshes the profile (name, photo, language), `provider_data` (username, premium, launch context such as `start_param`) and the `last_*` timestamps. It returns an access token and the player's personal bests. The game opens only after this succeeds.
2. **Play.** `POST /api/sessions` opens a game session (`in_progress`) for the chosen mode. Unfinished sessions of the same game are closed as `abandoned`.
3. **Discover** (v2.4.0). After each answered round the app asks `POST /api/discoveries` for related educational extras and shows them as map markers and chips. It never affects scores; see [../docs/DISCOVERY_SYSTEM.md](../docs/DISCOVERY_SYSTEM.md).
4. **Finish.** `POST /api/sessions/:id/complete` checks the result against the mode's rules, completes the session, and stores the result and a `game_result.recorded` outbox event in one transaction. The response says whether it is a new personal best. The Telegram back button in mid-game calls `POST /api/sessions/:id/abandon`.

Inside Telegram the game needs a successful sign-in. If it fails, the app shows why: "Try again" if the server can't be reached, "Close" (reopen from the bot) if Telegram's data is invalid or expired. Set `REQUIRE_LOGIN = false` in `index.html` to fall back to offline play instead. Opened in a normal browser, outside Telegram, the game works without the API and keeps bests on the device, as before.

| Method and path | Auth | Body | Response |
|---|---|---|---|
| `POST /api/auth/telegram` | none | `{initData, platform?, version?}` | `201` (new player) or `200`: `{token, expiresAt, player:{id, isNew, profile, telegram}, bests}` |
| `GET /api/me?game=<code>` | Bearer | | `{player:{id, profile}, bests:{<game>:{<mode>:{metric, best, plays, lastPlayedAt}}}}` |
| `POST /api/sessions` | Bearer | `{game, mode, clientPlatform}` | `201` `{session:{id, status, startedAt, roundsPerSession, ...}, abandonedSessions}` |
| `POST /api/sessions/:id/complete` | Bearer | `{score, correctCount, bestStreak?, stars?, details?}` | `201` `{result, player:{totalScore, gamesPlayed, level}, best:{metric, value, previous, isNew}}` (score on the session's scale: Easy 10/answer, Hard 20) |
| `POST /api/sessions/:id/abandon` | Bearer | | `204` |

Errors are `{error, code}`: `400/422` bad input or an impossible result, `401` invalid `initData` or token (code `invalid_init_data` or `unauthorized`), or genuine but expired `initData` (code `init_data_expired`), `404` unknown session or mode, `409` session already finished, `503` the database or login isn't configured. `total_rounds`, `duration_ms` and `xp_earned` are set by the server, never by the client.

The token is a signed, stateless `Bearer` token (HMAC with `SESSION_SECRET`, lifetime `SESSION_TTL_SECONDS`). The Mini App keeps it in memory only, gets a new one on every launch, and signs in again by itself when it runs out. If the launch data is by then older than `TELEGRAM_AUTH_MAX_AGE`, renewal fails and the app shows "Session expired": the player reopens the Mini App, and Telegram signs fresh data.

Without `DATABASE_URL`, `TELEGRAM_BOT_TOKEN` or `SESSION_SECRET`, the server still starts and `/api/health` still works (the deploy checks it), but the player endpoints answer `503`.

## Development

Requires Node.js 20.6 or later.

```bash
cd backend
cp .env.example .env     # set NODE_ENV=development if you like
npm install
npm run dev              # restarts on file changes
curl http://127.0.0.1:3020/api/health
npm test                 # API test on an in-memory PostgreSQL (PGlite); no setup needed
```

## Database

The PostgreSQL schema is defined with Prisma in `prisma/schema.prisma`. Read [docs/database.md](docs/database.md) before changing it. Prisma owns the schema and migrations. The API queries the database with plain SQL through `pg` (node-postgres), so there's no generated client and no build step on deploy.

```bash
npm run db:validate          # check the schema
npm run db:status            # pending migrations on DATABASE_URL
npm run db:migrate:deploy    # apply them (never resets data)
```

**Migrations are never applied automatically**, and `deploy.yml` doesn't run them. The same goes for content (`npm run content:import`). For v2.0.0 both must run **before** the code is deployed; see [DEVELOPMENT_GUIDE.md](../docs/DEVELOPMENT_GUIDE.md#deploying-a-release). On production an administrator runs `npm run db:migrate:deploy` manually, after taking a backup.

## Production: systemd

These steps are for a server administrator. **Nothing here runs automatically.** Paths assume the repository is checked out at `/home/projects/geographical-games`.

### 1. Create a dedicated service user

The `geogame` user doesn't exist by default. Create it as a system account with no login shell, no home directory, and no sudo or admin groups:

```bash
sudo useradd --system --user-group --no-create-home \
  --home-dir /nonexistent --shell /usr/sbin/nologin geogame

id geogame               # verify
```

Don't add `geogame` to `sudo`, `wheel`, `adm`, `docker`, or any other privileged group.

### 2. Make sure Node.js is at a path the service user can reach

```bash
which node
node --version
```

The unit file uses `/usr/bin/node`. If `which node` prints something else, edit `ExecStart=` to match. **If it prints a path inside a user's home directory (for example `~/.nvm/...`), `geogame` usually can't read it.** In that case, install a system-wide Node.js (for example from your distribution or NodeSource) so that it lives under `/usr/bin` or `/usr/local/bin`.

Check that the service user can run it:

```bash
sudo -u geogame /usr/bin/node --version
```

### 3. Install dependencies and create `.env`

Run as the user who owns the checkout (the deploy user):

```bash
cd /home/projects/geographical-games/backend
npm ci --omit=dev        # or `npm install --omit=dev` if there is no package-lock.json
cp .env.example .env
nano .env                # keep HOST=127.0.0.1 and PORT=3020; set DATABASE_URL,
                         # TELEGRAM_BOT_TOKEN and SESSION_SECRET (openssl rand -hex 32)
```

### 4. File ownership and permissions

The deploy user keeps ownership of the code, so `git pull` and deployments still work. The `geogame` group gets **read-only** access. The service never needs write access to its own code.

```bash
DEPLOY_USER=<deploy-user>    # the account that owns the checkout
APP=/home/projects/geographical-games/backend

# Application files: owner rw, group (geogame) read and traverse, others nothing
sudo chown -R "$DEPLOY_USER":geogame "$APP"
sudo chmod -R u=rwX,g=rX,o= "$APP"

# Secrets: owner rw, group read, others nothing
sudo chmod 640 "$APP/.env"

# New files from future deployments (git reset, npm ci) inherit the geogame group
sudo find "$APP" -type d -exec chmod g+s {} +
```

The automated deploy (`deploy.yml`) runs these steps as the deploy user. While the old API keeps running: export the new `backend/` into a staging directory (`backend/.deploy-stage.*`), `npm ci --omit=dev` there, check the code (syntax, and that the app and its dependencies load). Then: stop the service, update the code, swap `node_modules` by renaming (the previous one goes to `backend/.node_modules.old.*` and is deleted at the end), start the service, check `/api/health`. If installing or checking fails, the API is never stopped. If anything fails after the stop, the deploy restores the previous commit and `node_modules`, starts the API again, and still fails the job. Files in `node_modules` that the deploy user can't delete (owned by another user) no longer block a deploy; it prints a one-time `sudo` cleanup command. Run `npm`, `npm run db:*` and `scripts/repair.sh` as the deploy user, never as root. The deploy user needs passwordless sudo for the `systemctl` and `journalctl` commands, for example through `/etc/sudoers.d/geography-game-api` (edit it with `sudo visudo -f`):

```
<deploy-user> ALL=(root) NOPASSWD: /usr/bin/systemctl stop geography-game-api, /usr/bin/systemctl start geography-game-api, /usr/bin/systemctl restart geography-game-api, /usr/bin/systemctl status geography-game-api *, /usr/bin/systemctl is-active --quiet geography-game-api, /usr/bin/journalctl -u geography-game-api *
```

The deploy never installs or changes the unit file in `/etc/systemd/system`. That would let anyone who can push to `main` run code as root. It only prints a note when the installed unit differs from `deployment/geography-game-api.service.example`. An administrator then installs it by hand (step 5).

`geogame` also needs execute (traverse) permission on every parent directory:

```bash
namei -l "$APP/src/server.js"                     # look for missing x bits
sudo -u geogame test -r "$APP/.env" && echo ".env readable"
sudo -u geogame test -r "$APP/src/server.js" && echo "code readable"
```

If a parent such as `/home/projects` blocks access, grant only traverse: `sudo chmod o+x /home/projects` (or use `setfacl -m u:geogame:x /home/projects`).

### 5. Install and start the service

```bash
sudo cp /home/projects/geographical-games/backend/deployment/geography-game-api.service.example \
        /etc/systemd/system/geography-game-api.service
sudo nano /etc/systemd/system/geography-game-api.service   # fix ExecStart node path if needed
sudo systemd-analyze verify /etc/systemd/system/geography-game-api.service

sudo systemctl daemon-reload
sudo systemctl enable geography-game-api
sudo systemctl start geography-game-api
sudo systemctl status geography-game-api

curl http://127.0.0.1:3020/api/health
ss -ltnp | grep 3020     # must show 127.0.0.1:3020, never 0.0.0.0 or *
```

### Service management and logs

```bash
sudo systemctl daemon-reload                 # after editing the unit file
sudo systemctl enable geography-game-api     # start on boot
sudo systemctl start geography-game-api
sudo systemctl status geography-game-api
sudo systemctl restart geography-game-api    # after deploying new code or editing .env
sudo systemctl stop geography-game-api
sudo journalctl -u geography-game-api -f     # follow logs
```

The app writes its logs to stdout and stderr, and systemd captures them in the journal. It doesn't create any log files. On stop, systemd sends `SIGINT` and waits up to 30 seconds. The server closes connections and exits within 25 seconds.

### Firewall

Port 3020 is bound to loopback, so it can't be reached from outside. Don't open it in `ufw` or any other firewall.

## Nginx (manual)

**Nothing changes Nginx automatically.** The Mini App calls the API at `/api` on its own origin, so Telegram login only works once an administrator adds this block to the server block that serves `index.html`. The Mini App URL in @BotFather must point at that same domain. On a different origin, such as GitHub Pages, the game falls back to device-only bests. Leave the existing static frontend `location` blocks as they are.

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3020;

    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

`proxy_pass` has no trailing URI, so Nginx forwards the full `/api/...` path. That matches the app's route prefix. Test the config with `sudo nginx -t` before reloading. On this server, Nginx is GitLab's bundled one, which is managed through `gitlab-ctl`.
