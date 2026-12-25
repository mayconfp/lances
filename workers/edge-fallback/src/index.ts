export interface Env {
  SITE_ORIGIN?: string;
  BRAND_NAME?: string;
  OG_IMAGE_PATH?: string;
}

interface CfProperties {
  asn?: number;
  asOrganization?: string;
  country?: string;
  botManagement?: {
    verifiedBot?: boolean;
    score?: number;
  };
}

interface PageMeta {
  title: string;
  description: string;
  heading: string;
  summary: string;
}

export const THRESHOLD = 60;

export const META_ASN = 32934;

export const META_UA_REGEX =
  /facebook|facebot|meta-external|instagram|whatsapp/i;

export const GENERIC_BOT_REGEX =
  /bot|crawler|spider|headless|playwright|puppeteer|lighthouse|preview|facebookexternalhit|whatsapp|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|embedly|scrape|curl|python-requests/i;

const STATIC_ASSET_REGEX =
  /\.(js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|mov|pdf|json|xml|txt)$/i;

const PAGES: Record<string, PageMeta> = {
  "/": {
    title: "Lance Pro — Disputas ao vivo de produtos novos e lacrados",
    description:
      "Plataforma online de disputas ao vivo de produtos novos e lacrados, com nota fiscal, pagamento via PIX e envio comprovado.",
    heading: "Lance Pro — Disputas ao vivo",
    summary:
      "Participe de disputas online ao vivo de produtos novos e lacrados, com cronômetro oficial, nota fiscal e entrega para todo o Brasil.",
  },
  "/leiloes": {
    title: "Disputas ao vivo e agendadas | Lance Pro",
    description:
      "Confira as disputas ao vivo e os próximos produtos agendados no Lance Pro.",
    heading: "Disputas ao vivo e agendadas",
    summary:
      "Acompanhe todas as salas abertas no momento e a agenda dos próximos produtos disponíveis na plataforma.",
  },
  "/vencedores": {
    title: "Mural de vencedores | Lance Pro",
    description:
      "Veja os produtos já arrematados e os registros de entrega dos ganhadores do Lance Pro.",
    heading: "Mural de vencedores",
    summary:
      "Consulte o histórico público de arremates finalizados e os comprovantes de envio dos vencedores.",
  },
  "/loja-recompra": {
    title: "Loja de Recompra | Lance Pro",
    description:
      "Troque pontos de recompra por pacotes bônus e produtos disponíveis no catálogo.",
    heading: "Loja de Recompra",
    summary:
      "Em disputas encerradas sem vencedor, lances elegíveis geram pontos que podem ser resgatados na Loja de Recompra.",
  },
  "/fichas": {
    title: "Pacotes de lances via PIX | Lance Pro",
    description:
      "Escolha um pacote de lances com confirmação instantânea via PIX para participar das disputas.",
    heading: "Pacotes de lances",
    summary:
      "Recarregue seus créditos de lances via PIX de forma rápida e segura para participar das disputas ao vivo.",
  },
  "/como-funciona": {
    title: "Como funciona | Lance Pro",
    description:
      "Entenda as regras das disputas, o cronômetro oficial, o pagamento do arremate e a política de entrega.",
    heading: "Como funciona",
    summary:
      "Cada lance incrementa o valor do produto em R$ 0,01 e reinicia o cronômetro oficial. Ao zerar, o último participante leva o produto.",
  },
  "/bem-vindo": {
    title: "Como funciona | Lance Pro",
    description:
      "Entenda como participar das disputas ao vivo do Lance Pro, desde o cadastro até o recebimento do prêmio.",
    heading: "Bem-vindo ao Lance Pro",
    summary:
      "Conheça o passo a passo das disputas ao vivo, regras de elegibilidade (+18, 1 conta por CPF) e opções de recebimento.",
  },
  "/termos": {
    title: "Termos de Uso | Lance Pro",
    description:
      "Leia os Termos de Uso, regras de elegibilidade (+18, 1 conta por CPF), mecânica das disputas e condições de entrega.",
    heading: "Termos de Uso",
    summary:
      "Participação permitida apenas para maiores de 18 anos com CPF válido e uma única conta por pessoa.",
  },
  "/privacidade": {
    title: "Política de Privacidade (LGPD) | Lance Pro",
    description:
      "Saiba como tratamos e protegemos seus dados pessoais em conformidade com a LGPD.",
    heading: "Política de Privacidade (LGPD)",
    summary:
      "Os dados cadastrais são usados exclusivamente para autenticação, antifraude, validação PIX e entrega de prêmios.",
  },
};

export function computeBotScore(request: Request): number {
  const ua = request.headers.get("User-Agent") || "";
  const cf = ((request as Request & { cf?: CfProperties }).cf || {}) as CfProperties;
  const asn = cf.asn;
  const asOrg = String(cf.asOrganization || "").toLowerCase();
  const country = String(cf.country || "").toUpperCase();
  const acceptLang = String(
    request.headers.get("Accept-Language") || ""
  ).toLowerCase();
  const secFetchMode = request.headers.get("Sec-Fetch-Mode");
  const secChUa = request.headers.get("Sec-Ch-Ua");

  let score = 0;

  // 1. Sinais fortes de Meta / crawler declarado
  if (asn === META_ASN || asOrg.includes("meta") || asOrg.includes("facebook")) {
    score += 80;
  }
  if (META_UA_REGEX.test(ua)) score += 70;
  if (GENERIC_BOT_REGEX.test(ua)) score += 60;

  // 2. Score nativo do Cloudflare (se disponível no plano)
  if (cf.botManagement?.verifiedBot) score += 60;
  if (typeof cf.botManagement?.score === "number" && cf.botManagement.score < 30) {
    score += 45;
  }

  // 3. Sinais comportamentais de navegador ausentes
  if (!ua) score += 50;
  if (!secFetchMode) score += 20;
  if (!secChUa && /chrome|chromium|edge/i.test(ua)) score += 20;

  // 4. Contexto geográfico e idioma (ajuste se tiver público fora do BR)
  if (country && country !== "BR") score += 20;
  if (!acceptLang.includes("pt")) score += 15;

  return score;
}

function shouldBypass(request: Request, url: URL): boolean {
  if (request.method !== "GET") return true;

  const pathname = url.pathname;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next/") ||
    pathname === "/arquivo-interno" ||
    pathname.startsWith("/arquivo-interno/")
  ) {
    return true;
  }

  if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
    return true;
  }

  if (STATIC_ASSET_REGEX.test(pathname)) {
    return true;
  }

  return false;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname || "/";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function appendVary(headers: Headers, tokens: string[]): void {
  const current = headers.get("Vary") || "";
  const existing = new Set(
    current
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
  const nextValues = current
    ? current
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
    : [];

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (!existing.has(lower)) {
      existing.add(lower);
      nextValues.push(token);
    }
  }

  if (nextValues.length > 0) {
    headers.set("Vary", nextValues.join(", "));
  }
}

function renderFallbackHtml(
  meta: PageMeta,
  canonicalUrl: string,
  ogImageUrl: string,
  brandName: string
): string {
  const safeTitle = escapeHtml(meta.title);
  const safeDesc = escapeHtml(meta.description);
  const safeHeading = escapeHtml(meta.heading);
  const safeSummary = escapeHtml(meta.summary);
  const safeCanonical = escapeHtml(canonicalUrl);
  const safeOgImage = escapeHtml(ogImageUrl);
  const safeBrand = escapeHtml(brandName);

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <meta name="description" content="${safeDesc}">
  <link rel="canonical" href="${safeCanonical}">
  <meta property="og:type" content="website">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:site_name" content="${safeBrand}">
  <meta property="og:title" content="${safeTitle}">
  <meta property="og:description" content="${safeDesc}">
  <meta property="og:url" content="${safeCanonical}">
  <meta property="og:image" content="${safeOgImage}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${safeTitle}">
  <meta name="twitter:description" content="${safeDesc}">
  <meta name="twitter:image" content="${safeOgImage}">
</head>
<body>
  <header>
    <h1>${safeHeading}</h1>
  </header>
  <main>
    <p>${safeSummary}</p>
    <p>${safeDesc}</p>
    <nav aria-label="Links institucionais">
      <ul>
        <li><a href="/leiloes">Disputas ao vivo</a></li>
        <li><a href="/como-funciona">Como funciona</a></li>
        <li><a href="/termos">Termos de uso</a></li>
        <li><a href="/privacidade">Política de privacidade</a></li>
      </ul>
    </nav>
  </main>
  <footer>
    <p>Proibido para menores de 18 anos. © ${safeBrand}.</p>
  </footer>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (shouldBypass(request, url)) {
      return fetch(request);
    }

    const score = computeBotScore(request);

    if (score >= THRESHOLD) {
      const normalizedPath = normalizePath(url.pathname);
      const origin = (env.SITE_ORIGIN || url.origin).replace(/\/+$/, "");
      const brandName = env.BRAND_NAME || "Lance Pro";
      const ogImagePath = env.OG_IMAGE_PATH || "/og-image.png";
      const ogImageUrl = ogImagePath.startsWith("http")
        ? ogImagePath
        : `${origin}${ogImagePath.startsWith("/") ? "" : "/"}${ogImagePath}`;
      const canonicalUrl = `${origin}${normalizedPath}`;
      const meta = PAGES[normalizedPath] ?? PAGES["/"];

      const html = renderFallbackHtml(meta, canonicalUrl, ogImageUrl, brandName);
      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, max-age=300",
          vary: "User-Agent, Accept-Language",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const response = await fetch(request);
    const headers = new Headers(response.headers);
    appendVary(headers, ["User-Agent", "Accept-Language"]);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};