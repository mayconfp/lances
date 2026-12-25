#!/usr/bin/env bash
# Liga o envio diário do backup CRIPTOGRAFADO para o R2 (cópia fora do servidor).
# Rode como root:  sudo bash /opt/lances/app/deploy/configurar-backup-externo.sh
# Use uma chave do R2 SÓ para backups (permissão "Object Read & Write" só no bucket de backups),
# diferente da chave que o site usa. Você digita a chave aqui; ela não aparece na tela.
# Na chave de backup, em "Filtragem de endereço IP > Incluir", ponha o IPv4 do servidor:
# o envio sai sempre por ele (curl -4). Na chave do SITE não ponha filtro: o navegador
# do cliente envia e abre fotos direto no R2 com links assinados por ela.
set -euo pipefail
umask 077
mkdir -p /etc/lances
chmod 700 /etc/lances

read -r -p "ID da conta Cloudflare (Account ID): " ACCOUNT
read -r -p "Nome do bucket de backups [lances-backups]: " BUCKET
BUCKET=${BUCKET:-lances-backups}
read -r -p "Access Key ID (chave só de backups): " AK
read -r -s -p "Secret Access Key: " SK; echo

case "$ACCOUNT$BUCKET$AK$SK" in *'"'*|*"'"*|*' '*) echo "valor inválido (aspas ou espaço)"; exit 1;; esac

cat > /etc/lances/backup-externo.env <<CONF
R2_BACKUP_ACCOUNT_ID='$ACCOUNT'
R2_BACKUP_BUCKET='$BUCKET'
R2_BACKUP_ACCESS_KEY_ID='$AK'
R2_BACKUP_SECRET_ACCESS_KEY='$SK'
CONF
chmod 600 /etc/lances/backup-externo.env
echo "Salvo. Testando um backup agora..."
bash /opt/lances/app/deploy/backup-banco.sh
