# Blindagem para produção — Lance Pro

Checklist do que fazer ao subir o servidor. Os itens marcados **[código]** já estão feitos no projeto; o resto é configuração na VPS e na Cloudflare.

---

## 1. Cloudflare (a primeira barreira)

### DNS e SSL
- [ ] Domínio com **proxy ligado** (nuvem laranja) em `@` e `www`. Nenhum registro aponta para o IP da VPS sem proxy (nem `mail`, `ftp` ou `direct`); senão o IP real vaza.
- [ ] SSL/TLS → **Full (strict)**.
- [ ] SSL/TLS → Origin Server → gerar **certificado de origem** (15 anos) → salvar em `/etc/ssl/cloudflare/origin.pem` e `origin.key`.
- [ ] SSL/TLS → Origin Server → ligar **Authenticated Origin Pulls**. Baixar a CA da Cloudflare em `/etc/ssl/cloudflare/authenticated_origin_pull_ca.pem`. Com isso o Nginx recusa qualquer conexão que não venha da Cloudflare.
- [ ] Edge Certificates: **Always Use HTTPS**, **HSTS** (6 meses, incluir subdomínios), **TLS mínimo 1.2**, TLS 1.3 ligado.

### Robôs e IA
- [ ] Security → Bots → **Bot Fight Mode** ligado (ou Super Bot Fight Mode no plano Pro): "Definitely automated" = Block.
- [ ] Security → Bots → **Block AI Scrapers and Crawlers** ligado.
- [ ] **AI Audit / Crawl control**: bloquear todos os robôs de IA.
- [ ] Scrape Shield: **Email Address Obfuscation** e **Hotlink Protection** ligados.

### Regras de firewall (Security → WAF → Custom rules)
Em ordem:

1. **Bloquear scanners**
   `(http.request.uri.path contains "/.env") or (http.request.uri.path contains "/.git") or (http.request.uri.path contains "wp-") or (http.request.uri.path contains "phpmyadmin") or (http.request.uri.path contains "xmlrpc")` → **Block**
2. **Admin só para vocês**
   `(http.request.uri.path wildcard "/admin*") or (http.request.uri.path wildcard "/api/admin/*")` → **Managed Challenge**. Melhor ainda: usar o **Cloudflare Access** (Zero Trust, grátis até 50 pessoas) nessas rotas, com login por e-mail e código ou Google só para os e-mails dos admins. Assim, mesmo quem roubar a senha do painel não passa.
3. **Fora do Brasil precisa provar que é gente** (opcional, reduz muito os robôs)
   `(ip.src.country ne "BR") and not (http.request.uri.path wildcard "/api/webhooks/*")` → **Managed Challenge**
4. **Webhook do gateway liberado** (Skip dos produtos de bot para `/api/webhooks/*`). A assinatura HMAC é conferida na API.
5. **Robôs sem navegador**
   `(cf.client.bot) or (http.user_agent eq "") or (http.user_agent contains "python-requests") or (http.user_agent contains "curl") or (http.user_agent contains "Go-http-client")` e o caminho não é `/api/webhooks/*` → **Block** (os bons robôs de busca passam pela lista "verified bots" da própria Cloudflare).

### Limite de acessos (Security → WAF → Rate limiting rules)
| Caminho | Limite | Ação |
|---|---|---|
| `/api/auth/login` e `/api/auth/register` | 10 por minuto por IP | Block 10 min |
| `/api/auctions/*/bid` | 120 por minuto por IP | Block 1 min |
| `/api/*` | 600 por minuto por IP | Managed Challenge |
| `/*` | 1.200 por minuto por IP | Managed Challenge |

### Gerenciadas e DDoS
- [ ] WAF → **Cloudflare Managed Ruleset** e **OWASP Core Ruleset** ligados (plano Pro ou superior).
- [ ] DDoS → HTTP DDoS attack protection na sensibilidade **High**.
- [ ] **Under Attack Mode** só se estiver sob ataque (ele desafia todo mundo).

### Cache (alivia a VPS)
- [ ] Cache Rule: `/_next/static/*` e imagens → cache "Eligible", Edge TTL de 1 mês.
- [ ] Cache Rule: `/api/*` e `/ws` → **Bypass** (dados de disputa e conta nunca em cache).

---

## 2. Cloudflare R2 (fotos e vídeos)

- [x] **Bucket público** (fotos de produto e vídeos aprovados) — feito: `https://midia.globalnexus.sbs`, r2.dev desligado, hotlink ligado: servir por **domínio próprio** (ex.: `midia.SEU_DOMINIO.com.br`), não pelo `r2.dev`. Com o domínio próprio, WAF, hotlink e rate limit da Cloudflare valem para as mídias. Depois, **desligar o acesso r2.dev**.
- [ ] **Bucket privado** (vídeos de clientes em análise e comprovantes de saque): **sem acesso público**. Só abre por link assinado temporário gerado pela API **[código]**.
- [ ] **CORS** dos dois buckets: só `PUT` e `GET`, origem `https://SEU_DOMINIO.com.br`, cabeçalhos `content-type`, `content-length`.
- [ ] Token da API do R2: **novo token** só com "Object Read & Write" nos **dois buckets** (nada de "Admin"). O token usado no desenvolvimento foi compartilhado em conversa: **revogar**.
- [ ] Regra de ciclo de vida: apagar envios incompletos depois de 1 dia.
- [ ] Transform Rule no domínio de mídia: `X-Content-Type-Options: nosniff` e `Content-Disposition: attachment` para PDF.

---

## 3. VPS

Rodar o script `deploy/setup-servidor.sh` (revisar antes). Ele faz:

- [ ] Atualizações automáticas de segurança.
- [ ] SSH **só por chave**, sem root, porta 2222, só o usuário `deploy`.
- [ ] **Firewall (UFW)**: portas 80/443 abertas **apenas para os IPs da Cloudflare**; todo o resto fechado. O IP da VPS não responde para mais ninguém.
- [ ] Nginx com o arquivo `deploy/nginx/lances.conf`:
  - recusa acesso direto pelo IP;
  - exige o certificado da Cloudflare (mTLS);
  - limita acessos por IP (login, lances, API, site);
  - bloqueia robôs, scanners e caminhos como `.env`/`.git`/`wp-admin`;
  - corpo de requisição pequeno (o upload vai direto ao R2);
  - esconde versões (`server_tokens off`, sem `X-Powered-By`).
- [ ] **Fail2ban**: bane quem erra SSH, estoura o limite do Nginx ou varre caminhos.
- [ ] Proteções de rede do kernel (SYN flood, redirects, source route).

Além do script:
- [ ] API e site rodando com **usuário sem privilégio** (`deploy`), via PM2 ou systemd, só em `127.0.0.1` (3000 e 4000 nunca expostas).
- [ ] Postgres preso em `127.0.0.1` (já está no `docker-compose.yml`) com **senha forte nova**. Trocar `lances_dev_password`.
- [ ] Usuário do banco da aplicação **sem superusuário** (dono só das tabelas do projeto).
- [ ] **Backup diário** do Postgres, criptografado, enviado para fora da VPS (ex.: bucket R2 privado separado), com teste de restauração.
- [ ] `.env` com permissão `600`, dono `deploy`, nunca no Git.
- [ ] Monitoramento simples: alerta de disco, CPU e API fora do ar (ex.: UptimeRobot no `/api/health`).

---

## 4. Aplicação — variáveis de produção

```
NODE_ENV=production
WEB_ORIGIN=https://SEU_DOMINIO.com.br
DATABASE_URL=postgresql://...senha-forte...@127.0.0.1:5435/lances
HMAC_SECRET=<64+ caracteres aleatórios, novo>
PAYMENT_PROVIDER=veno
DEV_PAYMENTS=false
VENO_WEBHOOK_SECRET=...
VENO_WEBHOOK_URL=https://SEU_DOMINIO.com.br/api/webhooks/payments/veno
TRUST_PROXY=loopback
R2_PUBLIC_URL=https://midia.SEU_DOMINIO.com.br
```

A API **se recusa a iniciar** em produção se faltar algo crítico **[código]**: HMAC curto, `DATABASE_URL` ausente, `WEB_ORIGIN` sem https, gateway mock, `DEV_PAYMENTS` ligado, webhook sem segredo.

- [ ] Trocar a senha do admin (`Admin@123` do seed) por uma senha forte e única.
- [ ] Não rodar o seed em produção.

---

## 5. O que já está blindado no código

**Login e sessão**
- [código] Sessão em cookie `httpOnly`, `SameSite=Lax`, `Secure` e prefixo `__Host-` em produção (o JavaScript da página não lê o cookie, e subdomínio não consegue trocá-lo).
- [código] Token de sessão aleatório (256 bits), guardado no banco só como hash.
- [código] Senha com hash lento, bloqueio após erros seguidos, tempo mínimo de resposta (não revela se o e-mail existe), limite por IP e por e-mail.

**Virar admin**
- [código] Cadastro sempre cria `role = 'user'` (o campo não vem do navegador); os schemas são `.strict()` e recusam campos extras como `role`, `isAdmin` ou `tokens`.
- [código] Todas as rotas `/api/admin/*` passam por `requireAdmin`, que confere o papel no banco a cada requisição. O site não decide nada.
- [código] Nenhuma rota promove alguém a admin.

**Dados que saem nas respostas**
- [código] Disputas públicas e WebSocket **não mostram o ID real nem o username** (que é o código de indicação) de quem dá lance ou ganha. Vai só um código anônimo que a própria pessoa reconhece (`bidderKey`). O admin continua vendo os dados reais.
- [código] Nenhuma chave de API vai para o navegador (sem segredos em `NEXT_PUBLIC_*`).
- [código] Erros genéricos com `requestId`; sem stack trace e sem detalhes do banco (ID inválido vira 400).

**Requisições**
- [código] CORS e conferência de origem em toda mutação (anti-CSRF). Em produção, só o domínio oficial (localhost removido).
- [código] WebSocket só aceita conexão aberta pelo próprio site em produção, com limite de conexões por IP e mensagem de até 4 KB.
- [código] JSON de no máximo 64 KB, bloqueio de byte nulo, limite global por IP, limites de login, lance e upload.
- [código] Webhook do gateway com assinatura HMAC conferida no corpo exato.
- [código] Consultas sempre parametrizadas (sem SQL injection).

**Arquivos (fotos, vídeos, comprovantes)**
- [código] Upload direto ao R2 por link assinado de 15 minutos, com **tipo e tamanho travados na assinatura**.
- [código] Só JPG, PNG, WEBP, AVIF, MP4, MOV, WEBM e PDF (este só para comprovante do admin). **SVG, HTML, ZIP e executáveis não são aceitos.**
- [código] Ao concluir, a API lê os primeiros bytes e confere a **assinatura real do formato**. Um HTML, script ou ZIP renomeado para `.png`/`.mp4` é apagado.
- [código] Nome do arquivo gerado pelo servidor (UUID). O nome enviado pelo usuário nunca é usado, então não há path traversal.
- [código] A VPS não descompacta nem processa imagens, então não existe risco de zip bomb ou bomba de pixels no servidor.
- [código] Vídeo de cliente vai para o bucket privado e só fica público após aprovação do admin.
- [código] Links de imagem de produto: só `https://` ou arquivo do próprio site (bloqueia `javascript:`, `data:`, `http:`).

**Site (navegador)**
- [código] Content-Security-Policy: scripts só do próprio site, sem `<object>`, sem iframe de terceiros, conexões só com a API, o R2 e o ViaCEP, `frame-ancestors 'none'` (anti-clickjacking), `form-action 'self'`.
- [código] `X-Powered-By` desligado, sem source maps em produção, HSTS, nosniff, Referrer-Policy, Permissions-Policy.
- [código] React escapa todo texto vindo do usuário. O único HTML inline é o script fixo do tema, que não leva dado de usuário.
- [código] CSS injection: o tema é escolhido de uma lista fixa (enum). Nenhum CSS ou cor livre vem do banco para o `style`.
- [código] `robots.txt` recusa robôs de IA e esconde `/admin`, `/api`, `/minha-conta`; `/admin` com `noindex`.

---

## 6. Ainda recomendado (próximos passos)
- **2 fatores no login do admin** (código TOTP no app autenticador). Junto com o Cloudflare Access, fecha o painel.
- Log de auditoria enviado para fora da VPS (se invadirem, não conseguem apagar o rastro).
- Teste de invasão externo antes do lançamento.

## Blindagem (dezembro/2026)

- **Banco:** a API usa o usuário `lances_app` (só lê e grava dados; na auditoria só acrescenta).
  As migrações usam o dono (`MIGRATION_DATABASE_URL`). Em produção a API não sobe com superusuário.
  Criar ou refazer: `sudo bash deploy/banco-usuario-app.sh` (também depois de restaurar um backup).
- **Admin:** verificação em duas etapas obrigatória em produção; sessão de 12h que cai com 30 min
  parada; código do autenticador vale uma vez. Perdeu o celular: no servidor,
  `cd apps/api && sudo -u lances ADMIN_EMAIL=... npm run admin:reset-2fa`.
- **Cadastro e login:** Turnstile da Cloudflare (liga com `TURNSTILE_SITE_KEY` e `TURNSTILE_SECRET_KEY`
  no `.env`; `TURNSTILE_HOSTNAMES=globalnexus.sbs`).
- **Origem:** Authenticated Origin Pulls ligado na Cloudflare e `ssl_verify_client on` no nginx de borda.
- **fail2ban:** bane no nginx interno (`/etc/nginx/lances-bloqueados.conf`), que enxerga o IP real.
  Ver banidos: `fail2ban-client status lances-robos`; soltar: `fail2ban-client set lances-robos unbanip IP`.
- **Backup:** cópia diária criptografada com `deploy/backup-chave-publica.asc` (a chave privada fica
  fora do servidor). Envio para o R2: `sudo bash deploy/configurar-backup-externo.sh`.
