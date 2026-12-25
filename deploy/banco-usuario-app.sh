#!/usr/bin/env bash
# Cria (ou atualiza) o usuário da aplicação no Postgres, com poder mínimo, e troca o .env:
#   DATABASE_URL           -> usuário da aplicação (só lê e grava dados)
#   MIGRATION_DATABASE_URL -> usuário dono (só as migrações usam)
# Rode como root:  sudo bash /opt/lances/app/deploy/banco-usuario-app.sh
# Pode rodar de novo (ex.: depois de restaurar um backup): gera uma senha nova e refaz as permissões.
# A senha nunca aparece na tela nem na linha de comando.
set -euo pipefail
umask 077

ENV_FILE=${ENV_FILE:-/opt/lances/app/.env}
APP_ROLE=${APP_ROLE:-lances_app}
CONTAINER=${CONTAINER:-lances-postgres}
DIR=$(cd "$(dirname "$0")" && pwd)

get_env() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

OWNER_URL=$(get_env MIGRATION_DATABASE_URL || true)
[ -n "$OWNER_URL" ] || OWNER_URL=$(get_env DATABASE_URL)
[ -n "$OWNER_URL" ] || { echo "DATABASE_URL não encontrado em $ENV_FILE"; exit 1; }

# postgres(ql)://usuario:senha@host:porta/banco
REST=${OWNER_URL#*://}
OWNER_ROLE=${REST%%:*}
HOSTPART=${REST##*@}
DB_NAME=${HOSTPART#*/}; DB_NAME=${DB_NAME%%\?*}
HOSTPORT=${HOSTPART%%/*}
SCHEME=${OWNER_URL%%://*}

[ "$OWNER_ROLE" != "$APP_ROLE" ] || { echo "O DATABASE_URL já usa $APP_ROLE e não há MIGRATION_DATABASE_URL."; exit 1; }

APP_PW=$(openssl rand -hex 24)

{
  printf '\\set app_role %s\n\\set owner_role %s\n\\set db_name %s\n\\set app_pw %s\n' \
    "$APP_ROLE" "$OWNER_ROLE" "$DB_NAME" "$APP_PW"
  cat "$DIR/banco-usuario-app.sql"
} | docker exec -i "$CONTAINER" sh -c 'psql -q -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null

APP_URL="${SCHEME}://${APP_ROLE}:${APP_PW}@${HOSTPORT}/${DB_NAME}"

cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d%H%M%S)"
TMP=$(mktemp)
grep -vE '^(DATABASE_URL|MIGRATION_DATABASE_URL)=' "$ENV_FILE" > "$TMP" || true
printf 'DATABASE_URL=%s\nMIGRATION_DATABASE_URL=%s\n' "$APP_URL" "$OWNER_URL" >> "$TMP"
cat "$TMP" > "$ENV_FILE"   # mantém dono e permissão do arquivo original
rm -f "$TMP"

echo "Usuário $APP_ROLE pronto e .env atualizado (cópia do antigo: $ENV_FILE.bak-*)."
echo "Reinicie a API: systemctl restart lances-api"
