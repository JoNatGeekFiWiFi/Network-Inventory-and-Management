#!/usr/bin/env bash
#
# Update the Network Inventory & Management Platform on the VPS.
# Run ON THE SERVER as root:
#
#   sudo bash /opt/netinv/deploy/deploy.sh
#
# What it does, in order:
#   1. Back up the SQLite database (kept in <db dir>/deploy-backups, last 3 by default)
#   2. git pull
#   3. npm ci --omit=dev (exactly the lockfile; never rewrites it)
#   4. chown everything back to the service user
#   5. Restart the systemd service
#   6. Health-check the app; on failure, print exact rollback commands
#
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Please run with sudo/root." >&2; exit 1; fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
SERVICE="${SERVICE:-netinv}"
RUN_USER="${RUN_USER:-netinv}"

# Read DB_PATH + PORT from the systemd unit so we back up the *real* database
unit_env() { systemctl show "$SERVICE" -p Environment --value 2>/dev/null | tr ' ' '\n' | grep "^$1=" | head -1 | cut -d= -f2-; }
DB_PATH="${DB_PATH:-$(unit_env DB_PATH)}"; DB_PATH="${DB_PATH:-$APP_DIR/data.db}"
PORT="${PORT:-$(unit_env PORT)}"; PORT="${PORT:-3000}"

echo ">> App dir:  $APP_DIR"
echo ">> Service:  $SERVICE (user $RUN_USER, port $PORT)"
echo ">> Database: $DB_PATH"

# Abort before pulling or restarting if the configured production DB cannot be backed up.
BAK_DIR="$(dirname "$DB_PATH")/deploy-backups"
BAK_FILE=$(python3 "$SCRIPT_DIR/backup.py" deploy "$DB_PATH" "$BAK_DIR")
echo ">> Verified deploy snapshot: $BAK_FILE"

# 2. Pull the new code (remember where we were for rollback)
cd "$APP_DIR"
OLD_SHA="$(git rev-parse HEAD)"
# npm rewrites package-lock.json whenever it is run on the server by hand (`npm install`), or by a
# different npm version. That is never a real change — the lockfile in git is the source of truth —
# but git then refuses to pull ("your local changes would be overwritten"). Put git's copy back.
# Any OTHER tracked file edited on the server still stops the deploy, because that may be real work.
if ! git diff --quiet -- package-lock.json; then
  echo ">> Discarding server-side changes to package-lock.json (the copy in git is authoritative)"
  git checkout -- package-lock.json
fi
git pull --ff-only
NEW_SHA="$(git rev-parse HEAD)"
if [ "$OLD_SHA" = "$NEW_SHA" ]; then echo ">> Already up to date ($NEW_SHA)."; fi

# 3. Ownership FIRST — the pull above ran as root, so package.json/package-lock.json and any
#    newly added files are root-owned. npm install runs as $RUN_USER and needs to rewrite the
#    lockfile, so chowning after the install (as this used to) fails with EACCES.
chown -R "$RUN_USER":"$RUN_USER" "$APP_DIR" "$(dirname "$DB_PATH")"

# 4. Dependencies (lockfile-pinned, production only)
# `npm ci`, not `npm install`: it installs exactly what the lockfile says and never rewrites it, so
# the next pull cannot be blocked by a lockfile npm changed on its own.
sudo -u "$RUN_USER" bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"

# 4b. Re-assert ownership in case npm created root-owned cache/artifacts
chown -R "$RUN_USER":"$RUN_USER" "$APP_DIR"

# 5. Restart
systemctl restart "$SERVICE"
# The public demo runs the same checkout (deploy/demo-setup.sh), so it gets the new code too. Its
# data is kept — the nightly reset is what regenerates it.
if systemctl list-unit-files netinv-demo.service >/dev/null 2>&1 && systemctl is-enabled netinv-demo >/dev/null 2>&1; then
  systemctl restart netinv-demo && echo ">> Demo restarted"
fi

# 6. Health check. Allow a generous window: a release that adds a column to a large table has to
#    backfill it before the app listens. Backfilling bounding boxes for a statewide fiber import
#    (~8k routes) takes ~11s, and a 15s budget was close enough to that to fail a healthy deploy.
echo ">> Health check (up to 90s — a schema migration can delay first response)…"
ok=""
for i in $(seq 1 90); do
  code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/" || true)"
  if [ "$code" = "200" ]; then ok=1; break; fi
  if [ "$i" = "15" ]; then echo "   still starting (migration in progress?) — continuing to wait…"; fi
  sleep 1
done

if [ -n "$ok" ]; then
  echo
  echo "== Deploy OK: $(git log -1 --format='%h %s') =="
else
  echo
  echo "!! Deploy FAILED health check (no 200 from http://127.0.0.1:$PORT/)." >&2
  echo "!! Recent service log:" >&2
  journalctl -u "$SERVICE" -n 25 --no-pager >&2 || true
  echo >&2
  echo "!! To roll back:" >&2
  echo "     cd $APP_DIR && git reset --hard $OLD_SHA" >&2
  echo "     sudo -u $RUN_USER bash -c 'cd $APP_DIR && npm ci --omit=dev'" >&2
  [ -f "${BAK_FILE:-}" ] && echo "     cp '$BAK_FILE' '$DB_PATH'   # only if the new code migrated the DB" >&2
  echo "     chown -R $RUN_USER:$RUN_USER $APP_DIR && systemctl restart $SERVICE" >&2
  exit 1
fi
