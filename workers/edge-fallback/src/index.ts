import { getOgImageBytes } from "./og-image.js";

export interface Env {
  SITE_ORIGIN?: string;
  BRAND_NAME?: string;
  OG_IMAGE_PATH?: string;
}

interface CfProperties {
  asn?: number;
  asOrganization?: string;
  country?: string;
  httpProtocol?: string;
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
export const META_ASNS = new Set<number>([32934, 63293, 54115, 149642]);
const META_ORG_REGEX = /\b(meta platforms|facebook)\b/i;

// Provedores de nuvem / hospedagem / VPS / proxies (BR e exterior).
// Exclui propositalmente Cloudflare WARP / Apple Private Relay para evitar falso positivo.
export const DATACENTER_ASNS = new Set<number>([
  16509, 14618, 396982, 15169, 8075, 14061, 16276, 24940, 213230, 63949,
  20473, 51167, 40021, 31898, 45102, 37963, 132203, 45090, 12876, 60781,
  28753, 9009, 212238, 60068, 62240, 40676, 36352, 47583, 27715, 262589,
]);

export const DATACENTER_ORG_REGEX =
  /\b(amazon|aws|google cloud|microsoft corporation|azure|digitalocean|hetzner|ovh|contabo|linode|vultr|choopa|oracle|hostinger|locaweb|kinghost|scaleway|leaseweb|m247|datacamp|cdn77|clouvider|colocrossing|psychz|upcloud|kamatera|hostgator|godaddy|ionos|alibaba|tencent|huawei cloud|bright data|luminati|oxylabs|smartproxy|iproyal|packetstream)\b/i;

// Captura crawlers, fetchers e previewers oficiais, legados e internos da Meta/Facebook/Muse/WhatsApp,
// preservando clientes reais clicando em links dentro do app mobile do Instagram em rede residencial/móvel.
export const META_CRAWLER_UA_REGEX =
  /facebookexternalhit|facebookexternalua|facebookcatalog|facebookplatform|facebooksecurity|facebookscraper|facebookbot|facebot|meta-externalagent|meta-externalfetcher|meta-externalads|meta-external|meta-webindexer|meta-inspector|hatchfeed|agent\.meta\.ai|\bmuse[-\/]|visionutils|^\s*whatsapp\/|whatsapp\/[\d.]+$/i;

export const GENERIC_BOT_REGEX =
  /bot|crawler|spider|headless|playwright|puppeteer|selenium|webdriver|phantomjs|lighthouse|preview|facebookexternalhit|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|embedly|scrape|scrapy|curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|node-fetch|undici|axios|okhttp|apache-httpclient|postmanruntime|insomnia|jsdom|colly|zgrab|masscan|nmap|nikto|sqlmap|nuclei|ffuf|gobuster/i;

// Agentes de IA on-demand, crawlers especiais do Google/Bing (sem "bot" no nome),
// previewers sociais, auditores de SEO/performance, monitores e scanners.
// Não inclui "bytedance" nem "instagram" para preservar WebViews reais de celular.
export const EXTRA_AGENT_AND_CRAWLER_REGEX =
  /chatgpt-user|oai-searchbot|claude-user|claude-web|perplexity-user|mistralai-user|google-extended|google-cloudvertexbot|googleother|applebot-extended|bytespider|tiktokspider|ccbot|cohere-ai|diffbot|duckassistbot|petalbot|timpibot|webzio-extended|adsbot-google-mobile-apps|adsbot-google-mobile|adsbot-google|mediapartners-google|storebot-google|google-safety|google-inspectiontool|google-read-aloud|google-ads-creatives-assistant|google-ads-overview|google-adwords-instant|google-hoteladsverifier|duplexweb-google|apis-google|feedfetcher-google|google-site-verification|googleproducer|google-adwords|google-pagerenderer|google-favicon|bingpreview|adidxbot|msnbot|slurp|yandex|baiduspider|ia_archiver|snapchat|pinterest|vkshare|quora link preview|flipboardproxy|skypeuripreview|viber|line-poker|kakaotalk-scrap|gtmetrix|pingdom|statuscake|datadog|newrelic|uptimerobot|checkly|site24x7|freshping|hetrixtools|w3c_validator|validator\.nu|screaming frog|ahrefs|semrush|mj12|dotbot|rogerbot|blexbot|dataforseo|censys|shodan|internetmeasurement|expanse|rapid7|qualys/i;

const ROBOTS_TXT = [
  "User-agent: GPTBot",
  "Disallow: /",
  "User-agent: ChatGPT-User",
  "Disallow: /",
  "User-agent: OAI-SearchBot",
  "Disallow: /",
  "User-agent: ClaudeBot",
  "Disallow: /",
  "User-agent: Claude-User",
  "Disallow: /",
  "User-agent: Claude-Web",
  "Disallow: /",
  "User-agent: anthropic-ai",
  "Disallow: /",
  "User-agent: CCBot",
  "Disallow: /",
  "User-agent: Google-Extended",
  "Disallow: /",
  "User-agent: Google-CloudVertexBot",
  "Disallow: /",
  "User-agent: GoogleOther",
  "Disallow: /",
  "User-agent: PerplexityBot",
  "Disallow: /",
  "User-agent: Perplexity-User",
  "Disallow: /",
  "User-agent: MistralAI-User",
  "Disallow: /",
  "User-agent: Bytespider",
  "Disallow: /",
  "User-agent: Amazonbot",
  "Disallow: /",
  "User-agent: Applebot-Extended",
  "Disallow: /",
  "User-agent: meta-externalagent",
  "Disallow: /",
  "User-agent: meta-externalfetcher",
  "Disallow: /",
  "User-agent: meta-externalads",
  "Disallow: /",
  "User-agent: meta-webindexer",
  "Disallow: /",
  "User-agent: HatchFeed",
  "Disallow: /",
  "User-agent: FacebookBot",
  "Disallow: /",
  "User-agent: Diffbot",
  "Disallow: /",
  "User-agent: cohere-ai",
  "Disallow: /",
  "User-agent: ImagesiftBot",
  "Disallow: /",
  "User-agent: Omgilibot",
  "Disallow: /",
  "User-agent: YouBot",
  "Disallow: /",
  "",
  "User-agent: *",
  "Allow: /",
  "Disallow: /admin",
  "Disallow: /api/",
  "Disallow: /minha-conta",
  "Disallow: /afiliado",
  "Disallow: /entrar",
  "Disallow: /cadastro",
  "Disallow: /arquivo-interno",
  "",
].join("\n");

const STATIC_ASSET_REGEX =
  /\.(js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|mov|pdf|json|xml|txt)$/i;

const PUBLIC_CACHEABLE_API_PATHS = new Set<string>([
  "/api/auctions",
  "/api/public-config",
  "/api/stats",
  "/api/transparency",
  "/api/reviews",
  "/api/products",
  "/api/prize-calendar",
]);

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

function hasSessionCookie(request: Request): boolean {
  const cookie = request.headers.get("Cookie") || "";
  return /(?:^|;\s*)(?:__Host-)?lp_session=/.test(cookie);
}

export function isAutomatedApiClient(request: Request): boolean {
  const ua = request.headers.get("User-Agent") || "";
  const cf = ((request as Request & { cf?: CfProperties }).cf || {}) as CfProperties;
  const asn = typeof cf.asn === "number" ? cf.asn : undefined;
  const asOrg = String(cf.asOrganization || "");
  const secChUa = String(request.headers.get("Sec-Ch-Ua") || "");
  const isAuthenticated = hasSessionCookie(request);

  return (
    !ua ||
    /headlesschrome/i.test(secChUa) ||
    (asn !== undefined && META_ASNS.has(asn)) ||
    META_ORG_REGEX.test(asOrg) ||
    META_CRAWLER_UA_REGEX.test(ua) ||
    GENERIC_BOT_REGEX.test(ua) ||
    EXTRA_AGENT_AND_CRAWLER_REGEX.test(ua) ||
    Boolean(cf.botManagement?.verifiedBot) ||
    (!isAuthenticated &&
      ((asn !== undefined && DATACENTER_ASNS.has(asn)) ||
        DATACENTER_ORG_REGEX.test(asOrg)))
  );
}

export function computeBotScore(request: Request): number {
  const ua = request.headers.get("User-Agent") || "";
  const cf = ((request as Request & { cf?: CfProperties }).cf || {}) as CfProperties;
  const asn = typeof cf.asn === "number" ? cf.asn : undefined;
  const asOrg = String(cf.asOrganization || "").toLowerCase();
  const country = String(cf.country || "").toUpperCase();
  const accept = String(request.headers.get("Accept") || "").toLowerCase();
  const acceptLang = String(
    request.headers.get("Accept-Language") || ""
  ).toLowerCase();
  const secFetchMode = request.headers.get("Sec-Fetch-Mode");
  const secChUa = String(request.headers.get("Sec-Ch-Ua") || "");
  const upgradeInsecureRequests = request.headers.get("Upgrade-Insecure-Requests");
  const httpProtocol = String(cf.httpProtocol || "");
  const isAuthenticated = hasSessionCookie(request);

  let score = 0;

  // 1. Sinais fortes de Meta / crawlers / agentes de IA / data centers
  if ((asn !== undefined && META_ASNS.has(asn)) || META_ORG_REGEX.test(asOrg)) {
    score += 80;
  }
  if (
    !isAuthenticated &&
    ((asn !== undefined && DATACENTER_ASNS.has(asn)) ||
      DATACENTER_ORG_REGEX.test(asOrg))
  ) {
    score += 65;
  }
  if (META_CRAWLER_UA_REGEX.test(ua)) score += 70;
  if (GENERIC_BOT_REGEX.test(ua) || EXTRA_AGENT_AND_CRAWLER_REGEX.test(ua)) score += 65;

  // 2. Score nativo do Cloudflare (se disponível no plano)
  if (cf.botManagement?.verifiedBot) score += 60;
  if (typeof cf.botManagement?.score === "number" && cf.botManagement.score < 30) {
    score += 45;
  }

  // 3. Consistência de protocolo e cabeçalhos de navegador
  if (!ua) score += 50;
  if (/headlesschrome/i.test(secChUa)) score += 80;
  if ((httpProtocol === "HTTP/1.0" || httpProtocol === "HTTP/1.1") && ua.includes("Mozilla/5.0")) {
    score += 20;
  }
  if (accept && !accept.includes("text/html")) {
    score += 35;
  }
  if (!secFetchMode && !upgradeInsecureRequests) {
    score += 25;
  }
  if (!secChUa && /chrome|chromium|edge/i.test(ua) && !/crios|edgios/i.test(ua)) {
    score += 20;
  }

  // 4. Contexto geográfico e idioma
  if (country && country !== "BR") score += 20;
  if (!acceptLang.includes("pt")) score += 15;

  return score;
}

function shouldBypass(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return true;

  const pathname = url.pathname;
  if (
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
        <li><a href="/bem-vindo">Como funciona</a></li>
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

function getEdgeCache(): Cache | null {
  return typeof caches !== "undefined" && caches?.default ? caches.default : null;
}

async function serveStaticBotHtml(
  request: Request,
  url: URL,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const responseHeaders: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, max-age=300",
    vary: "User-Agent, Accept-Language",
    "x-content-type-options": "nosniff",
  };

  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: responseHeaders });
  }

  const normalizedPath = normalizePath(url.pathname);
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(
    `https://edge-bot-cache.internal${normalizedPath}`,
    { method: "GET" }
  );
  if (edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        status: 200,
        headers: responseHeaders,
      });
    }
  }

  const origin = (env.SITE_ORIGIN || url.origin).replace(/\/+$/, "");
  const brandName = env.BRAND_NAME || "Lance Pro";
  const ogImagePath = env.OG_IMAGE_PATH || "/og-image.png";
  const ogImageUrl = ogImagePath.startsWith("http")
    ? ogImagePath
    : `${origin}${ogImagePath.startsWith("/") ? "" : "/"}${ogImagePath}`;
  const canonicalUrl = `${origin}${normalizedPath}`;
  const meta = PAGES[normalizedPath] ?? PAGES["/"];

  const html = renderFallbackHtml(meta, canonicalUrl, ogImageUrl, brandName);
  if (edgeCache) {
    ctx.waitUntil(
      edgeCache.put(
        cacheKey,
        new Response(html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "public, s-maxage=600",
          },
        })
      )
    );
  }

  return new Response(html, {
    status: 200,
    headers: responseHeaders,
  });
}

async function handlePublicApiRequest(
  request: Request,
  url: URL,
  ctx: ExecutionContext
): Promise<Response> {
  const pathname = url.pathname;
  const cookieHeader = request.headers.get("Cookie") || "";
  const isAnon = !cookieHeader.includes("lp_session");
  const isCacheablePath = PUBLIC_CACHEABLE_API_PATHS.has(pathname);

  if (request.method === "GET" && isAnon && isCacheablePath) {
    const edgeCache = getEdgeCache();
    const cacheKey = new Request(
      `https://edge-api-cache.internal${pathname}${url.search}`,
      { method: "GET" }
    );

    if (edgeCache) {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const hitHeaders = new Headers(cached.headers);
        hitHeaders.set("cache-control", "no-store");
        hitHeaders.set("x-edge-cache", "HIT");
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: hitHeaders,
        });
      }
    }

    const originRes = await fetch(request);
    if (edgeCache && originRes.status === 200 && !originRes.headers.has("Set-Cookie")) {
      const toCacheHeaders = new Headers(originRes.headers);
      toCacheHeaders.set("cache-control", "public, s-maxage=2");
      const toCache = new Response(originRes.clone().body, {
        status: originRes.status,
        statusText: originRes.statusText,
        headers: toCacheHeaders,
      });
      ctx.waitUntil(edgeCache.put(cacheKey, toCache));

      const clientHeaders = new Headers(originRes.headers);
      clientHeaders.set("x-edge-cache", "MISS");
      return new Response(originRes.body, {
        status: originRes.status,
        statusText: originRes.statusText,
        headers: clientHeaders,
      });
    }

    return originRes;
  }

  return fetch(request);
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. Webhooks de pagamento (ex.: Veno HMAC) têm prioridade máxima: só POST passa à VPS.
    if (pathname.startsWith("/api/webhooks/")) {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: {
            allow: "POST",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      return fetch(request);
    }

    // 2. Serve /og-image.png e /robots.txt direto da memória na borda (zero carga na VPS).
    if (pathname === "/og-image.png") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: {
            allow: "GET, HEAD",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      const body = request.method === "HEAD" ? null : getOgImageBytes();
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "cache-control": "public, max-age=86400, s-maxage=604800, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }

    if (pathname === "/robots.txt") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: {
            allow: "GET, HEAD",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }
      return new Response(request.method === "HEAD" ? null : ROBOTS_TXT, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=3600, s-maxage=86400",
          "x-content-type-options": "nosniff",
        },
      });
    }

    // 3. Interceptação prioritária de bots, crawlers, agentes de IA e datacenters
    //    ANTES de qualquer fetch(request), bypass de arquivos estáticos, /_next/*, /api/* ou WS.
    if (isAutomatedApiClient(request)) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Forbidden", {
          status: 403,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        return new Response("Forbidden", {
          status: 403,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }

      if (pathname.startsWith("/api/")) {
        return new Response(
          JSON.stringify({ error: "Acesso automatizado bloqueado na borda" }),
          {
            status: 403,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "private, no-store",
              "x-content-type-options": "nosniff",
            },
          }
        );
      }

      if (
        pathname.startsWith("/_next/") ||
        pathname === "/arquivo-interno" ||
        pathname.startsWith("/arquivo-interno/") ||
        STATIC_ASSET_REGEX.test(pathname)
      ) {
        return new Response("Forbidden", {
          status: 403,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      }

      return serveStaticBotHtml(request, url, env, ctx);
    }

    // 4. Micro-cache de 2s em APIs públicas para navegadores reais anônimos.
    if (pathname.startsWith("/api/")) {
      return handlePublicApiRequest(request, url, ctx);
    }

    // 5. Bypass para não-GET/HEAD, _next, WebSockets, honeypot e assets estáticos de usuários reais.
    if (shouldBypass(request, url)) {
      return fetch(request);
    }

    const score = computeBotScore(request);
    const normalizedPath = normalizePath(pathname);
    const origin = (env.SITE_ORIGIN || url.origin).replace(/\/+$/, "");

    // 6. Fallback HTML estático na borda para requisições HTML heurísticas (score >= THRESHOLD).
    if (score >= THRESHOLD) {
      return serveStaticBotHtml(request, url, env, ctx);
    }

    // 7. Evita 404 na VPS redirecionando /como-funciona para a rota real /bem-vindo.
    if (normalizedPath === "/como-funciona") {
      return Response.redirect(`${origin}/bem-vindo`, 301);
    }

    // 8. Pass-through transparente em streaming para navegadores reais.
    const response = await fetch(request);
    const headers = new Headers(response.headers);
    appendVary(headers, ["User-Agent", "Accept-Language"]);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
} satisfies ExportedHandler<Env>;
