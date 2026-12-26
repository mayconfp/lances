import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const nodeEnv = process.env.NODE_ENV || "development";

/**
 * Proxies confiáveis para ler o IP real do X-Forwarded-For (valor do `trust proxy` do Express).
 * Padrão "loopback": o Next (rewrite /api/*) e o Caddy rodam na mesma máquina; uma conexão
 * vinda de fora direto na porta da API nunca tem o X-Forwarded-For aceito.
 * "false" desliga; também aceita lista de IPs/CIDR separados por vírgula.
 */
function parseTrustProxy(raw: string | undefined): boolean | string[] | string {
  const v = (raw ?? "loopback").trim();
  if (v === "" || v === "false" || v === "0") return false;
  return v.includes(",") ? v.split(",").map((s) => s.trim()).filter(Boolean) : v;
}

export const config = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  port: Number(process.env.API_PORT || 4000),
  /** Só a própria máquina (nginx/Next) fala com a API; nunca a internet direto. */
  host: process.env.API_HOST || "127.0.0.1",
  databaseUrl:
    process.env.DATABASE_URL ||
    "postgresql://lances:lances_dev_password@127.0.0.1:5435/lances",
  webOrigin: process.env.WEB_ORIGIN || "http://localhost:3000",
  // Em produção só o domínio oficial; localhost fica liberado apenas em desenvolvimento.
  allowedOrigins: Array.from(
    new Set(
      nodeEnv === "production"
        ? [process.env.WEB_ORIGIN || ""].filter(Boolean)
        : [process.env.WEB_ORIGIN || "http://localhost:3000", "http://localhost:3000", "http://127.0.0.1:3000"]
    )
  ),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  paymentProvider: (process.env.PAYMENT_PROVIDER || "mock").trim().toLowerCase(),
  /** Simulador de PIX: só liga quando DEV_PAYMENTS=true explicitamente. */
  devPayments: process.env.DEV_PAYMENTS === "true",
  hmacSecret: process.env.HMAC_SECRET || "",
  veno: {
    baseUrl: (process.env.VENO_BASE_URL || "https://venopagments.com").replace(/\/+$/, ""),
    clientId: process.env.VENO_CLIENT_ID || "",
    clientSecret: process.env.VENO_CLIENT_SECRET || "",
    /** Segredo do webhook (Dashboard → API → revelar credenciais, começa com whsec_). */
    webhookSecret: process.env.VENO_WEBHOOK_SECRET || "",
    /** URL pública HTTPS que a Veno chama (ex.: túnel ngrok/cloudflared em ambiente local). */
    webhookUrl: process.env.VENO_WEBHOOK_URL || "",
    timeoutMs: Number(process.env.VENO_TIMEOUT_MS || 20_000),
  },
  // __Host-: o navegador só aceita o cookie com Secure, sem Domain e path "/" (não dá para
  // um subdomínio sobrescrever a sessão). Em desenvolvimento (http) usa o nome simples.
  sessionCookieName: nodeEnv === "production" ? "__Host-lp_session" : "lp_session",
  sessionMaxAgeMs: 1000 * 60 * 60 * 24 * 30,
  /** A conta de admin mexe no dinheiro: sessão curta e que cai quando fica parada. */
  adminSessionMaxAgeMs: 1000 * 60 * 60 * 12,
  adminSessionIdleMs: 1000 * 60 * 30,
  /**
   * Em produção o admin só usa o painel depois de ligar a verificação em duas etapas.
   * ADMIN_REQUIRE_2FA=false desliga (só para emergência); fora de produção vem desligado.
   */
  adminRequire2fa:
    process.env.ADMIN_REQUIRE_2FA !== undefined
      ? process.env.ADMIN_REQUIRE_2FA === "true"
      : nodeEnv === "production",
  authMinResponseMs: 400,
  turnstile: {
    siteKey: (process.env.TURNSTILE_SITE_KEY || "").trim(),
    secretKey: (process.env.TURNSTILE_SECRET_KEY || "").trim(),
    /** Domínios aceitos no token (vazio = qualquer um da chave). Ex.: globalnexus.sbs */
    hostnames: (process.env.TURNSTILE_HOSTNAMES || "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  },
  maxPendingPaymentsPerUser: 5,
  referralHoldDays: 7,
  referralWindowMonths: 12,
  referralPayoutMinCents: 2000,
  videoRewardBonusTokens: 10,
  /**
   * Saques: por padrão o admin faz o PIX por fora e anexa o comprovante. Envio automático pelo
   * gateway (Cash Out) só com PAYOUT_VIA_GATEWAY=true.
   */
  payoutViaGateway: (process.env.PAYOUT_VIA_GATEWAY || "").trim().toLowerCase() === "true",

  // Cloudflare R2 (S3 compatível): fotos, vídeos de envio e comprovantes.
  // Os arquivos vão do navegador direto para o R2 (URL pré-assinada), sem passar pela VPS.
  /** Bot do Telegram dos admins (token do @BotFather). Vazio = bot desligado. */
  telegram: {
    botToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
  },

  r2: {
    accountId: (process.env.R2_ACCOUNT_ID || "").trim(),
    accessKeyId: (process.env.R2_ACCESS_KEY_ID || "").trim(),
    secretAccessKey: (process.env.R2_SECRET_ACCESS_KEY || "").trim(),
    /** Bucket público (servido por R2_PUBLIC_URL): fotos de produto, vídeos de envio aprovados. */
    publicBucket: (process.env.R2_PUBLIC_BUCKET || "").trim(),
    /** Bucket privado (sem acesso público): vídeos de clientes em análise e comprovantes de saque. */
    privateBucket: (process.env.R2_PRIVATE_BUCKET || "").trim(),
    /** Domínio público do bucket público, ex.: https://midia.seudominio.com */
    publicUrl: (process.env.R2_PUBLIC_URL || "").trim().replace(/\/+$/, ""),
    /** Endpoint S3 (opcional; padrão https://<ACCOUNT_ID>.r2.cloudflarestorage.com). */
    endpoint: (process.env.R2_ENDPOINT || "").trim().replace(/\/+$/, ""),
  },
};

export function isVenoConfigured(): boolean {
  return Boolean(config.veno.clientId && config.veno.clientSecret);
}

export function isR2Configured(): boolean {
  const r = config.r2;
  return Boolean(
    (r.accountId || r.endpoint) &&
      r.accessKeyId &&
      r.secretAccessKey &&
      r.publicBucket &&
      r.privateBucket &&
      r.publicUrl
  );
}

export function validateCriticalSecrets() {
  if (!config.hmacSecret || config.hmacSecret.length < 32) {
    throw new Error(
      "HMAC_SECRET ausente ou curto demais (mínimo 32 caracteres). Defina no .env antes de iniciar."
    );
  }

  if (!["mock", "veno"].includes(config.paymentProvider)) {
    throw new Error(
      `PAYMENT_PROVIDER inválido: "${config.paymentProvider}". Use "veno" ou "mock".`
    );
  }

  if (config.paymentProvider === "mock" && !config.devPayments) {
    throw new Error(
      "PAYMENT_PROVIDER=mock exige DEV_PAYMENTS=true. Para pagamentos reais use PAYMENT_PROVIDER=veno."
    );
  }

  if (config.paymentProvider === "veno" && !isVenoConfigured()) {
    throw new Error(
      "PAYMENT_PROVIDER=veno exige VENO_CLIENT_ID e VENO_CLIENT_SECRET no .env."
    );
  }

  if (config.veno.webhookUrl && !config.veno.webhookUrl.startsWith("https://")) {
    throw new Error("VENO_WEBHOOK_URL precisa ser HTTPS.");
  }

  if (config.r2.publicUrl && !/^https?:\/\//.test(config.r2.publicUrl)) {
    throw new Error("R2_PUBLIC_URL precisa começar com https://");
  }
  if (config.r2.publicBucket && config.r2.publicBucket === config.r2.privateBucket) {
    throw new Error(
      "R2_PUBLIC_BUCKET e R2_PRIVATE_BUCKET precisam ser buckets diferentes (o privado não pode ter acesso público)."
    );
  }

  if (config.isProduction) {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL é obrigatório em produção (a senha padrão de desenvolvimento não pode ser usada).");
    }
    if (!config.webOrigin.startsWith("https://") || config.allowedOrigins.length === 0) {
      throw new Error("WEB_ORIGIN precisa ser o domínio oficial com https:// em produção.");
    }
    if (config.paymentProvider !== "veno") {
      throw new Error("Em produção use PAYMENT_PROVIDER=veno (o mock é só para testes).");
    }
    if (config.devPayments) {
      throw new Error("DEV_PAYMENTS=true não é permitido com NODE_ENV=production.");
    }
    if (config.paymentProvider === "veno" && !config.veno.webhookSecret) {
      throw new Error("VENO_WEBHOOK_SECRET é obrigatório em produção.");
    }
    if (config.paymentProvider === "veno" && !config.veno.webhookUrl) {
      throw new Error("VENO_WEBHOOK_URL é obrigatório em produção.");
    }
    if (
      process.env.ALLOW_NO_TURNSTILE !== "true" &&
      (!config.turnstile.siteKey || !config.turnstile.secretKey)
    ) {
      throw new Error(
        "TURNSTILE_SITE_KEY e TURNSTILE_SECRET_KEY são obrigatórios em produção (ou defina ALLOW_NO_TURNSTILE=true em emergência)."
      );
    }
  }
}
