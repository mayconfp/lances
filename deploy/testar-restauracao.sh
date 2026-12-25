#!/usr/bin/env bash
# Restaura o backup mais recente num banco temporário, confere as tabelas e apaga o temporário.
# Não toca no banco de verdade.
set -euo pipefail

DIR=/opt/lances/backups
LATEST=$(ls -1t "$DIR"/lances_*.sql.gz | head -1)
echo "testando: $LATEST"

docker exec lances-postgres sh -c 'dropdb -U "$POSTGRES_USER" --if-exists lances_restore_test && createdb -U "$POSTGRES_USER" lances_restore_test'
gunzip -c "$LATEST" \
  | docker exec -i lances-postgres sh -c 'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d lances_restore_test' > /dev/null
docker exec lances-postgres sh -c "psql -At -U \"\$POSTGRES_USER\" -d lances_restore_test -c \"SELECT 'tabelas=' || (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public') || ' usuarios=' || (SELECT count(*) FROM users) || ' pagamentos=' || (SELECT count(*) FROM payments) || ' disputas=' || (SELECT count(*) FROM auctions)\""
docker exec lances-postgres sh -c 'dropdb -U "$POSTGRES_USER" lances_restore_test'
echo "restauração ok"
