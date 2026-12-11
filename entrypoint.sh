#!/bin/sh
set -e
echo "[Sia Entrypoint] Waiting for PostgreSQL..."
until nc -z $(echo $DATABASE_URL | sed 's|.*@||' | sed 's|/.*||' | sed 's|:| |') ; do
  sleep 1
done
echo "[Sia Entrypoint] PostgreSQL is up."
echo "[Sia Entrypoint] Syncing Prisma schema..."
npx prisma db push --skip-generate --accept-data-loss
echo "[Sia Entrypoint] Starting Sia AI Service..."
exec node dist/index.js
