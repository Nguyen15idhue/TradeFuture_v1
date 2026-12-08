#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

FILE="${1:-}"
if [ -z "$FILE" ]; then
  echo "usage: scripts/restore.sh backups/copilot-YYYYmmdd-HHMMSS.sql.gz" >&2
  exit 1
fi

if [ ! -f "$FILE" ]; then
  echo "file not found: $FILE" >&2
  exit 1
fi

case "$FILE" in
  *.gz)
    gzip -dc "$FILE" | docker compose exec -T db sh -c \
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root "$MYSQL_DATABASE"'
    ;;
  *)
    docker compose exec -T db sh -c \
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -u root "$MYSQL_DATABASE"' < "$FILE"
    ;;
esac

echo "restored: $FILE"
