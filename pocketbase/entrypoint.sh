#!/bin/sh
# Makes sure the superuser in PB_ADMIN_EMAIL / PB_ADMIN_PASSWORD exists with that password, then
# starts PocketBase. Running the upsert on every start is what makes a password changed in
# Coolify (or .env) take effect on the next restart; it changes nothing when they already match.
set -eu

if [ -z "${PB_ADMIN_EMAIL:-}" ] || [ -z "${PB_ADMIN_PASSWORD:-}" ]; then
  cat >&2 <<'EOF'
pocketbase: PB_ADMIN_EMAIL and PB_ADMIN_PASSWORD must both be set.
  They are the PocketBase superuser the API signs in as, and the login for the dashboard (/_/).
  Add them to .env (local) or to the resource's Environment Variables (Coolify), e.g.
    PB_ADMIN_EMAIL=admin@example.com
    PB_ADMIN_PASSWORD=<a long random password>
  then start the stack again. See docs/KLORA_COOLIFY.md.
EOF
  exit 1
fi

# The API creates and changes its collections itself, at start-up. Left to its default,
# PocketBase would also write each of those changes out as a JS migration file (--automigrate),
# and a fresh instance would replay them next to the API's own setup and fail with "Collection
# name must be unique". So: no automigrate, and migrations read only from a folder inside
# /pb_data that nothing in this image writes to, never from a stray pb_migrations/ in the cwd.
PB_FLAGS="--dir /pb_data --migrationsDir /pb_data/pb_migrations --automigrate=false"

# Creates the database on first start (an empty /pb_data is fine) and the superuser in it.
# shellcheck disable=SC2086
/usr/local/bin/pocketbase superuser upsert "$PB_ADMIN_EMAIL" "$PB_ADMIN_PASSWORD" $PB_FLAGS >/dev/null

# shellcheck disable=SC2086
exec /usr/local/bin/pocketbase serve --http 0.0.0.0:8090 $PB_FLAGS "$@"
