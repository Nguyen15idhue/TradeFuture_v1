#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p backups

STAMP="$(date +%Y%m%d-%H%M%S)"
FILE="backups/copilot-$STAMP.sql.gz"

docker compose exec -T db sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -u root --single-transaction --routines --triggers "$MYSQL_DATABASE"' \
  | gzip > "$FILE"

# Keep the newest 14 backups.
ls -1t backups/copilot-*.sql.gz 2>/dev/null | tail -n +15 | xargs -r rm -f

echo "backup: $FILE"
