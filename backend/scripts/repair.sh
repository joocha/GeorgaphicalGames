#!/usr/bin/env bash
# Check and repair the production database, then reload the API.
#
#   bash backend/scripts/repair.sh            # check, ask, repair, restart, check again
#   bash backend/scripts/repair.sh --check    # read-only health check only
#   bash backend/scripts/repair.sh --yes      # no confirmation prompt
#   bash backend/scripts/repair.sh --baseline # also record hand-applied migrations (see below)
#
# Run on the server as the deploy user, the owner of the checkout (needs sudo
# for systemctl only). It refuses to run as root on a checkout root doesn't own.
# Steps, each skipped when not needed:
#   1. health check (prisma/checks/health_check.sql, read-only)
#   2. pg_dump backup to ~/backups/ (always, before any change)
#   3. database tools: the pinned Prisma CLI in backend/db-tools/ (installed
#      with `npm run db:tools:install` if missing). Runs from the live
#      checkout, i.e. the deployed commit, so the database is never migrated
#      ahead of the running code. The API's node_modules is not touched.
#   4. pending migrations: stop the API, `prisma migrate deploy`
#      If the schema exists but Prisma's history table doesn't (migrations
#      were run by hand with psql), `migrate deploy` refuses (P3005). With
#      --baseline, and only when Prisma's drift check shows the database
#      matches schema.prisma exactly and every other health check passes,
#      each migration is recorded as applied (`prisma migrate resolve`).
#      Nothing in the schema or data changes.
#   5. `npm run content:import` (idempotent: only inserts/updates what changed)
#   6. restart the API, wait for /api/health
#   7. health check again; exit 1 if anything still fails
#
# It never deletes data, never edits game results, never runs migrate dev/reset.
# Docs: docs/DEVELOPMENT_GUIDE.md ("Health check and repair").
set -euo pipefail

APP_DIR="${APP_DIR:-/home/projects/geographical-games}"
SERVICE="${SERVICE:-geography-game-api}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3020/api/health}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups}"
CHECK_SQL="$APP_DIR/backend/prisma/checks/health_check.sql"

SYSTEMCTL="${SYSTEMCTL:-systemctl}"   # overridable for tests only
MODE=repair; ASSUME_YES=0; BASELINE=0
for a in "$@"; do
  case "$a" in
    --check) MODE=check ;;
    --yes|-y) ASSUME_YES=1 ;;
    --baseline) BASELINE=1 ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
die() { printf '\033[31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }
if [ -z "${SUDO+x}" ]; then SUDO=""; [ "$(id -u)" -eq 0 ] || SUDO="sudo"; fi   # SUDO= overridable for tests

for c in psql pg_dump git npm node curl; do command -v "$c" >/dev/null || die "$c is not installed"; done
# Run as the checkout's owner (the deploy user), never as root on a checkout root
# doesn't own: npm and Prisma would leave root-owned files in node_modules and
# db-tools/node_modules that later deploys can't replace. sudo is used only for systemctl.
OWNER=$(ls -ld "$APP_DIR" | awk '{print $3}')
if [ "$(id -u)" -eq 0 ] && [ "$OWNER" != "root" ]; then
  die "don't run this as root: $APP_DIR belongs to $OWNER. Run: sudo -u $OWNER bash $0 $*"
fi
[ -f "$APP_DIR/backend/.env" ] || die "$APP_DIR/backend/.env not found (set APP_DIR=...)"
set -a; . "$APP_DIR/backend/.env"; set +a
export PRISMA_HIDE_UPDATE_MESSAGE=1
[ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL is not set in backend/.env"

HEALTH_OUT=""
health() {  # prints the report; returns 1 when a check FAILs
  HEALTH_OUT=$(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -P pager=off -f "$CHECK_SQL" 2>&1 | grep -v 'no version information available') \
    || die "health check could not run"
  echo "$HEALTH_OUT"
  ! grep -q 'NEEDS REPAIR' <<<"$HEALTH_OUT"
}
sql() { psql "$DATABASE_URL" -X -qtA -v ON_ERROR_STOP=1 -c "$1" 2>&1 | grep -v 'no version information available'; }

say "Health check (read-only)"
if health; then HEALTHY=1; else HEALTHY=0; fi
[ "$MODE" = check ] && exit $((1 - HEALTHY))

DEPLOYED=$(git -C "$APP_DIR" rev-parse HEAD)
say "Deployed commit: $(git -C "$APP_DIR" log -1 --format='%h %s' "$DEPLOYED")"
# Hand-applied migrations (schema present, no Prisma history)?
NEEDS_BASELINE=$(sql "SELECT to_regclass('_prisma_migrations') IS NULL AND to_regclass('game_results') IS NOT NULL")
if [ "$NEEDS_BASELINE" = "t" ] && [ "$BASELINE" -ne 1 ]; then
  echo
  echo "The schema exists but Prisma's migration history is missing (migrations were applied by hand)."
  echo "prisma migrate deploy refuses such a database. Re-run with --baseline to record the migrations"
  echo "as applied; it first verifies that the database matches schema.prisma exactly."
  exit 1
fi
if [ "$HEALTHY" -eq 1 ]; then
  echo "Database is healthy. The repair will only re-run the (idempotent) content import and restart the API."
fi
if [ "$ASSUME_YES" -ne 1 ]; then
  read -r -p "Back up the database, apply pending migrations/content and restart $SERVICE? [y/N] " ans
  [[ "$ans" =~ ^[Yy]$ ]] || { echo "Nothing changed."; exit 0; }
fi

say "1/5 Backup"
mkdir -p "$BACKUP_DIR"
BACKUP="$BACKUP_DIR/geo-$(date +%F-%H%M%S).dump"
pg_dump "$DATABASE_URL" -Fc -f "$BACKUP" || die "backup failed; nothing was changed"
echo "Saved $BACKUP ($(du -h "$BACKUP" | cut -f1))"

say "2/5 Database tools (Prisma CLI for $DEPLOYED)"
STOPPED=0
cleanup() {
  # Never leave the API down because a step failed after stopping it.
  if [ "$STOPPED" -eq 1 ]; then echo "Starting $SERVICE again after an error..."; $SUDO $SYSTEMCTL start "$SERVICE" || true; fi
}
trap cleanup EXIT
cd "$APP_DIR/backend"
# The API is installed without dev dependencies, so it has no Prisma CLI.
# Install only the pinned CLI into db-tools/ (separate node_modules).
prisma() { node scripts/prisma.js "$@"; }
if ! prisma --version >/dev/null 2>&1; then
  npm run --silent db:tools:install --loglevel=error || die "could not install the database tools (npm run db:tools:install). Backup: $BACKUP"
fi
prisma --version | grep -E '^prisma ' || true

say "3/5 Migrations"
if [ "$NEEDS_BASELINE" = "t" ]; then
  echo "Baseline: checking that the database matches schema.prisma of $DEPLOYED ..."
  set +e
  DRIFT=$(prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code 2>&1)
  DRIFT_CODE=$?
  set -e
  if [ "$DRIFT_CODE" -ne 0 ]; then
    echo "$DRIFT"
    die "the database does not match schema.prisma (exit $DRIFT_CODE); not baselining. Fix by hand. Backup: $BACKUP"
  fi
  OTHER_FAILS=$(grep -E '^ *FAIL' <<<"$HEALTH_OUT" | grep -vc '| migrations ' || true)
  [ "$OTHER_FAILS" -eq 0 ] || die "$OTHER_FAILS other health check(s) fail; not baselining. Backup: $BACKUP"
  echo "Schema matches and all other checks pass. Recording migrations as applied:"
  for m in $(ls prisma/migrations | grep -E '^[0-9]' | sort); do
    prisma migrate resolve --applied "$m" >/dev/null 2>&1 \
      || die "could not record $m (run: npm run prisma -- migrate resolve --applied $m). Backup: $BACKUP"
    echo "  recorded $m"
  done
fi
STATUS=$(prisma migrate status 2>&1 || true)
echo "$STATUS" | grep -E 'migration|Database schema|not yet been applied|up to date' || true
if grep -qi 'failed' <<<"$STATUS"; then
  die "a migration is marked as failed; resolve it by hand (prisma migrate resolve). Backup: $BACKUP"
elif grep -qi 'not yet been applied' <<<"$STATUS"; then
  echo "Pending migrations found: stopping $SERVICE so old code never runs on a half-migrated database."
  $SUDO $SYSTEMCTL stop "$SERVICE"; STOPPED=1
  prisma migrate deploy
elif ! grep -qi 'up to date' <<<"$STATUS"; then
  echo "$STATUS"
  die "could not read the migration status (see above); nothing was migrated. Backup: $BACKUP"
else
  echo "No pending migrations."
fi

say "4/5 Content import"
npm run --silent content:import

say "5/5 Restart $SERVICE"
$SUDO $SYSTEMCTL restart "$SERVICE"; STOPPED=0
for i in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then echo "API is up: $(curl -fsS "$HEALTH_URL")"; break; fi
  [ "$i" -eq 30 ] && { $SUDO journalctl -u "$SERVICE" -n 40 --no-pager || true; die "API did not answer $HEALTH_URL after 30 s"; }
  sleep 1
done

say "Health check after repair"
if health; then
  printf '\n\033[32mAll checks passed.\033[0m Backup kept at %s\n' "$BACKUP"
else
  printf '\n\033[31mSome checks still fail (see above).\033[0m Backup: %s\n' "$BACKUP"; exit 1
fi
