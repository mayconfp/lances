#!/usr/bin/env bash
# Backup do banco (pg_dump compactado). Roda todo dia pelo lances-backup.timer.
# Guarda os últimos 14 dias em /opt/lances/backups (só root lê: tem dados pessoais).
set -euo pipefail

DIR=/opt/lances/backups
KEEP_DAYS=14
STAMP=$(date +%Y-%m-%d_%H%M)
FILE="$DIR/lances_$STAMP.sql.gz"

mkdir -p "$DIR"
chmod 700 "$DIR"

docker exec lances-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
  | gzip -9 > "$FILE.tmp"
gzip -t "$FILE.tmp"            # arquivo íntegro
mv "$FILE.tmp" "$FILE"
chmod 600 "$FILE"

find "$DIR" -name 'lances_*.sql.gz' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $FILE ($(du -h "$FILE" | cut -f1))"
