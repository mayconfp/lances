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
# Alguns terminais pelo navegador não colam em campo escondido: por isso a chave aparece
# enquanto você cola e a tela é limpa logo depois.
read -r -p "Secret Key (cole e aperte Enter): " SECRET
printf '\033[1A\033[2K'; clear 2>/dev/null || true
SECRET=$(printf '%s' "$SECRET" | tr -d '[:space:]')
SITE=$(printf '%s' "$SITE" | tr -d '[:space:]')
if [ -z "$SECRET" ]; then echo "A chave secreta veio vazia. Nada foi alterado. Rode de novo e cole a chave."; exit 1; fi
if [ "$SECRET" = "$SITE" ]; then echo "Você colou a chave do site no lugar da secreta. Nada foi alterado."; exit 1; fi
case "$SITE$SECRET" in *[!A-Za-z0-9_-]*) echo "A chave tem caracteres inválidos. Nada foi alterado."; exit 1;; esac
echo "Chave secreta recebida (${#SECRET} caracteres)."

cp -p "$ENV_FILE" "$ENV_FILE.bak-$(date +%Y%m%d%H%M%S)"
TMP=$(mktemp)
grep -vE '^(TURNSTILE_SITE_KEY|TURNSTILE_SECRET_KEY)=' "$ENV_FILE" > "$TMP" || true
printf 'TURNSTILE_SITE_KEY=%s\nTURNSTILE_SECRET_KEY=%s\n' "$SITE" "$SECRET" >> "$TMP"
grep -q '^TURNSTILE_HOSTNAMES=' "$TMP" || echo 'TURNSTILE_HOSTNAMES=globalnexus.sbs' >> "$TMP"
cat "$TMP" > "$ENV_FILE"
rm -f "$TMP"
systemctl restart lances-api
OK=0
for _ in $(seq 1 30); do
  sleep 2
  if curl -fsS http://127.0.0.1:4000/api/public-config 2>/dev/null | grep -q "\"turnstileSiteKey\":\"$SITE\""; then OK=1; break; fi
done
if [ "$OK" = 1 ]; then
  echo "Pronto: a verificação anti-robô está ligada no cadastro e no login."
else
  echo "A API reiniciou, mas a verificação não aparece ligada. Confira as chaves."
fi
