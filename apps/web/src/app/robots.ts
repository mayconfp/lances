import type { MetadataRoute } from "next";

/**
 * robots.txt: buscadores podem ver as páginas públicas; áreas privadas ficam fora.
 * Robôs de IA são recusados aqui (os que respeitam) e bloqueados de fato na Cloudflare.
 */
const AI_BOTS = [
  "GPTBot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "ClaudeBot",
  "Claude-Web",
  "anthropic-ai",
  "CCBot",
  "Google-Extended",
  "PerplexityBot",
  "Bytespider",
  "Amazonbot",
  "Applebot-Extended",
  "meta-externalagent",
  "FacebookBot",
  "Diffbot",
  "cohere-ai",
  "ImagesiftBot",
  "Omgilibot",
  "YouBot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      ...AI_BOTS.map((userAgent) => ({ userAgent, disallow: "/" })),
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/admin", "/api/", "/minha-conta", "/afiliado", "/entrar", "/cadastro", "/arquivo-interno"],
      },
    ],
  };
}
