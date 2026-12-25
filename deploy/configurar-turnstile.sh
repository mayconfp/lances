#!/usr/bin/env bash
# Liga a caixinha anti-robô (Cloudflare Turnstile) no cadastro e no login.
# Rode como root:  sudo bash /opt/lances/app/deploy/configurar-turnstile.sh
# A chave SECRETA fica no painel da Cloudflare: Turnstile > "Lance Pro - cadastro e login" >
# Settings (ou "Manage") > Secret Key. Você cola aqui; ela não aparece na tela.
set -euo pipefail
ENV_FILE=${ENV_FILE:-/opt/lances/app/.env}
DEFAULT_SITE_KEY=0x4AAAAAAHAtTk0gXn1N_HJP

read -r -p "Site Key (Enter = $DEFAULT_SITE_KEY): " SITE
SITE=${SITE:-$DEFAULT_SITE_KEY}
read -r -s -p "Secret Key: " SECRET; echo
case "$SITE$SECRET" in *[!A-Za-z0-9_-]*|"") echo "valor inválido"; exit 1;; esac

cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d%H%M%S)"
TMP=$(mktemp)
grep -vE '^(TURNSTILE_SITE_KEY|TURNSTILE_SECRET_KEY)=' "$ENV_FILE" > "$TMP" || true
printf 'TURNSTILE_SITE_KEY=%s\nTURNSTILE_SECRET_KEY=%s\n' "$SITE" "$SECRET" >> "$TMP"
grep -q '^TURNSTILE_HOSTNAMES=' "$TMP" || echo 'TURNSTILE_HOSTNAMES=globalnexus.sbs' >> "$TMP"
cat "$TMP" > "$ENV_FILE"
rm -f "$TMP"
systemctl restart lances-api
sleep 4
if curl -fsS http://127.0.0.1:4000/api/public-config | grep -q "\"turnstileSiteKey\":\"$SITE\""; then
  echo "Pronto: a verificação anti-robô está ligada no cadastro e no login."
else
  echo "A API reiniciou, mas a verificação não aparece ligada. Confira as chaves."
fi
