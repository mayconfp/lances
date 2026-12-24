import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Cabeçalhos de segurança do site (o navegador nunca confia no conteúdo de terceiros).
 * - script-src: só o próprio site (inline é necessário para o Next e o tema).
 * - connect-src: API/WebSocket do próprio site, upload direto no R2 e consulta de CEP.
 * - img/media: https (fotos do R2 e links de produto); nada de http nem de outros esquemas.
 * - frame-ancestors 'none': ninguém coloca o site dentro de um iframe (clickjacking).
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https://*.r2.cloudflarestorage.com https://viacep.com.br${isDev ? " ws://localhost:4000 ws://127.0.0.1:4000 http://localhost:4000" : " wss:"}`,
  "frame-src 'none'",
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
