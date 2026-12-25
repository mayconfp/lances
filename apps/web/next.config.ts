import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Domínio público do site (ex.: globalnexus.sbs), lido na hora do build. Serve para liberar o
 * WebSocket só para o próprio domínio. Sem ele, fica 'self' (navegadores atuais aceitam o wss
 * do mesmo domínio por ele).
 */
const siteHost = (process.env.PUBLIC_SITE_HOST || "").trim().replace(/[^a-z0-9.-]/gi, "");
const wsSource = siteHost ? ` wss://${siteHost}` : "";
/** Verificação anti-robô da Cloudflare (Turnstile) no cadastro e no login. */
const turnstile = "https://challenges.cloudflare.com";

/**
 * Cabeçalhos de segurança do site (o navegador nunca confia no conteúdo de terceiros).
 * - script-src: só o próprio site (inline é necessário para o Next e o tema).
 * - connect-src: API/WebSocket do próprio site, upload direto no R2 e consulta de CEP.
 * - challenges.cloudflare.com: só a caixinha anti-robô (Turnstile) do cadastro e do login.
 * - img/media: https (fotos do R2 e links de produto); nada de http nem de outros esquemas.
 * - frame-ancestors 'none': ninguém coloca o site dentro de um iframe (clickjacking).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${turnstile}${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.r2.cloudflarestorage.com https://viacep.com.br ${turnstile}${isDev ? " ws://localhost:4000 ws://127.0.0.1:4000 http://localhost:4000" : wsSource}`,
  `frame-src ${turnstile}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]),
];

const nextConfig: NextConfig = {
  // Não anuncia "X-Powered-By: Next.js" (menos pista para quem tenta mapear a plataforma).
  poweredByHeader: false,
  // Nunca publica o código-fonte original (source maps) no navegador em produção.
  productionBrowserSourceMaps: false,
  // Permite uma prévia paralela (ex.: NEXT_DIST_DIR=.next-preview next dev -p 3001)
  // sem sobrescrever o build de produção em .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@lances/shared"],
  eslint: {
    ignoreDuringBuilds: true,
  },
  webpack(config) {
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Painel admin fora dos buscadores.
      { source: "/admin/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }] },
      { source: "/admin", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" }] },
    ];
  },
  async rewrites() {
    const apiTarget = process.env.API_INTERNAL_URL || "http://127.0.0.1:4000";
    return [
      {
        source: "/api/:path*",
        destination: `${apiTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
