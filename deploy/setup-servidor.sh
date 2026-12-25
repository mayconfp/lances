#!/usr/bin/env bash
# Blindagem da VPS (Ubuntu 22.04/24.04). Rodar como root UMA vez, revisando cada bloco.
# Antes: crie o usuário "deploy" com sua chave SSH e teste o login por chave numa 2ª janela.
set -euo pipefail

SSH_PORT=2222
DEPLOY_USER=deploy

echo "== 1. Atualizações automáticas de segurança"
apt-get update && apt-get -y upgrade
apt-get -y install unattended-upgrades ufw fail2ban nginx curl
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== 2. SSH: só chave, sem root, porta $SSH_PORT"
cat > /etc/ssh/sshd_config.d/99-lances.conf <<CONF
Port $SSH_PORT
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowUsers $DEPLOY_USER
MaxAuthTries 3
LoginGraceTime 20
X11Forwarding no
AllowTcpForwarding no
ClientAliveInterval 300
ClientAliveCountMax 2
CONF
cp ssh-endurecimento.conf /etc/ssh/sshd_config.d/00-lances-endurecimento.conf
sshd -t && systemctl reload ssh || systemctl reload sshd

echo "== 3. Firewall: 80/443 SÓ da Cloudflare; SSH aberto (proteja com fail2ban ou restrinja ao seu IP)"
ufw --force reset
ufw default deny incoming
ufw default allow outgoing
ufw allow $SSH_PORT/tcp
for ip in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do
  ufw allow proto tcp from "$ip" to any port 80,443
done
ufw --force enable
# Docker publica portas por fora do UFW: o Postgres já está preso em 127.0.0.1 no docker-compose.yml.

echo "== 4. IP real da Cloudflare para o Nginx"
{
  for ip in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do
    echo "set_real_ip_from $ip;"
  done
} > /etc/nginx/cloudflare-realip.conf

echo "== 5. Kernel: proteções de rede"
cat > /etc/sysctl.d/99-lances.conf <<CONF
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
net.ipv4.tcp_max_syn_backlog = 4096
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
fs.protected_hardlinks = 1
fs.protected_symlinks = 1
CONF
sysctl --system >/dev/null

echo "== 6. Nginx + Fail2ban"
# CA da Cloudflare para o Authenticated Origin Pulls (ligue também no painel: SSL/TLS > Origin Server).
mkdir -p /etc/ssl/cloudflare
curl -fsS https://developers.cloudflare.com/ssl/static/authenticated_origin_pull_ca.pem \
  -o /etc/ssl/cloudflare/authenticated_origin_pull_ca.pem
touch /etc/nginx/lances-bloqueados.conf
cp nginx/lances.conf /etc/nginx/sites-available/lances.conf
ln -sf /etc/nginx/sites-available/lances.conf /etc/nginx/sites-enabled/lances.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx
cp fail2ban/jail.local /etc/fail2ban/jail.local
cp fail2ban/filter.d/*.conf /etc/fail2ban/filter.d/
cp fail2ban/action.d/*.conf /etc/fail2ban/action.d/
systemctl enable --now fail2ban && systemctl restart fail2ban

echo "Pronto. Confira: ufw status | fail2ban-client status | nginx -t"
