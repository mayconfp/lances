#!/usr/bin/env bash
# Backup do banco (pg_dump compactado). Roda todo dia pelo lances-backup.timer.
# 1. Guarda os últimos 14 dias em /opt/lances/backups (só root lê: tem dados pessoais).
# 2. Se existir a chave pública (/etc/lances/backup-chave-publica.asc), cria também uma cópia
#    CRIPTOGRAFADA (.gpg). Só abre com a chave privada, que NÃO fica no servidor.
# 3. Se existir /etc/lances/backup-externo.env (criado por configurar-backup-externo.sh), envia a
#    cópia criptografada para o bucket de backups no R2 e apaga a cópia .gpg local.
set -euo pipefail

DIR=/opt/lances/backups
KEEP_DAYS=14
STAMP=$(date +%Y-%m-%d_%H%M)
FILE="$DIR/lances_$STAMP.sql.gz"
PUBKEY=/etc/lances/backup-chave-publica.asc
EXTERNO=/etc/lances/backup-externo.env

mkdir -p "$DIR"
chmod 700 "$DIR"

docker exec lances-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges' \
  | gzip -9 > "$FILE.tmp"
gzip -t "$FILE.tmp"            # arquivo íntegro
mv "$FILE.tmp" "$FILE"
chmod 600 "$FILE"

find "$DIR" -name 'lances_*.sql.gz' -mtime +"$KEEP_DAYS" -delete
echo "backup ok: $FILE ($(du -h "$FILE" | cut -f1))"

if [ -s "$PUBKEY" ]; then
  GNUPGHOME=$(mktemp -d)
  export GNUPGHOME
  trap 'rm -rf "$GNUPGHOME"' EXIT
  gpg --batch --quiet --yes --trust-model always --recipient-file "$PUBKEY" \
    --encrypt --output "$FILE.gpg" "$FILE"
  chmod 600 "$FILE.gpg"
  echo "cópia criptografada: $FILE.gpg"

  if [ -s "$EXTERNO" ]; then
    # shellcheck disable=SC1090
    . "$EXTERNO"
    KEY="db/$(basename "$FILE").gpg"
    URL="https://${R2_BACKUP_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BACKUP_BUCKET}/${KEY}"
    # A chave e o segredo vão por arquivo (-K), nunca na linha de comando (ps mostraria).
    # -4: sai sempre pelo IPv4 fixo do servidor (o IPv6 dele muda), para a chave de
    # backup poder ficar travada nesse IP no Cloudflare ("Filtragem de endereço IP").
    CURLCFG=$(mktemp)
    chmod 600 "$CURLCFG"
    printf 'user = "%s:%s"\n' "$R2_BACKUP_ACCESS_KEY_ID" "$R2_BACKUP_SECRET_ACCESS_KEY" > "$CURLCFG"
    if curl -4 -sS --fail --retry 3 --max-time 600 -K "$CURLCFG" --aws-sigv4 "aws:amz:auto:s3" \
         -H "Content-Type: application/octet-stream" -T "$FILE.gpg" "$URL" -o /dev/null; then
      echo "enviado para o R2: ${R2_BACKUP_BUCKET}/${KEY}"
      rm -f "$FILE.gpg"
    else
      echo "FALHA ao enviar o backup para o R2 (a cópia criptografada ficou em $FILE.gpg)" >&2
      rm -f "$CURLCFG"
      exit 1
    fi
    rm -f "$CURLCFG"
  fi
  # Cópias .gpg que não subiram: guarda só 3 dias.
  find "$DIR" -name 'lances_*.sql.gz.gpg' -mtime +3 -delete
fi
