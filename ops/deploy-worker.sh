#!/bin/bash
# Run from anywhere: ops/deploy-worker.sh <path-to-a-file-holding-the-cloudflare-token>
# Prints WORKER_URL and a freshly generated STATS_KEY. Store that key in the vault, never in git.
# Deploy the دليل الدوا worker + D1 database. Free plan only. New names only.
set -u
TOK="${1:-}"; [ -z "$TOK" ] && { echo "usage: deploy-worker.sh <token-file>"; exit 1; }
T=$(cat "$TOK" 2>/dev/null) || { echo "no token"; exit 1; }
API=https://api.cloudflare.com/client/v4
H="Authorization: Bearer $T"
A=$(curl -s -H "$H" "$API/accounts" | jq -r '.result[0].id')
echo "account: $A"
[ -z "$A" ] || [ "$A" = "null" ] && { echo "cannot read account"; exit 1; }

# 1. database (reuse if it already exists)
DB=$(curl -s -H "$H" "$API/accounts/$A/d1/database" | jq -r '.result[]?|select(.name=="dawa-db")|.uuid')
if [ -z "$DB" ]; then
  DB=$(curl -s -X POST -H "$H" -H 'Content-Type: application/json' --data '{"name":"dawa-db"}' \
       "$API/accounts/$A/d1/database" | jq -r '.result.uuid // empty')
fi
[ -z "$DB" ] && { echo "D1 create failed"; exit 1; }
echo "d1: $DB"

# 2. schema, one statement per call
q() { curl -s -X POST -H "$H" -H 'Content-Type: application/json' \
      --data "$(jq -nc --arg s "$1" '{sql:$s}')" "$API/accounts/$A/d1/database/$DB/query" | jq -c '{success,errors}'; }
q "CREATE TABLE IF NOT EXISTS price_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, drug INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '', spec TEXT NOT NULL DEFAULT '', shown REAL NOT NULL DEFAULT 0, price REAL NOT NULL, pharmacy TEXT NOT NULL DEFAULT '', as_of TEXT NOT NULL DEFAULT '', page TEXT NOT NULL DEFAULT '', ip_hash TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'new')"
q "CREATE INDEX IF NOT EXISTS idx_reports_status ON price_reports(status, created_at)"
q "CREATE TABLE IF NOT EXISTS counters (day TEXT NOT NULL, event TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, event))"

# 3. worker with bindings
STATS=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 28)
SALT=$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 20)
META=$(jq -nc --arg db "$DB" --arg sk "$STATS" --arg salt "$SALT" '{main_module:"index.js",compatibility_date:"2024-11-01",bindings:[{type:"d1",name:"DB",id:$db},{type:"secret_text",name:"STATS_KEY",text:$sk},{type:"secret_text",name:"IP_SALT",text:$salt}]}')
curl -s -X PUT -H "$H" \
  -F "metadata=$META;type=application/json" \
  -F "index.js=@$(dirname "$0")/worker/index.js;type=application/javascript+module" \
  "$API/accounts/$A/workers/scripts/dawa-api" | jq -c '{success,errors}'

SUB=$(curl -s -H "$H" "$API/accounts/$A/workers/subdomain" | jq -r '.result.subdomain')
echo "WORKER_URL=https://dawa-api.$SUB.workers.dev"
echo "STATS_KEY=$STATS"
