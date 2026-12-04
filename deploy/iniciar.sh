#!/bin/sh
# Arranque en Cloud Run: recupera la base desde Cloud Storage y la sigue replicando mientras corre la app.
set -e
if [ -n "$BUCKET" ]; then
  litestream restore -config deploy/litestream.yml -if-replica-exists -if-db-not-exists "$DB_PATH"
  exec litestream replicate -config deploy/litestream.yml -exec "node --disable-warning=ExperimentalWarning src/server.js"
fi
exec node --disable-warning=ExperimentalWarning src/server.js
