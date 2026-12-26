import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

let tmpDir = "";
let mod;

function makeReq(
  ua,
  extraHeaders = {},
  cf = { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
  url = "https://globalnexus.sbs/"
) {
  const headers = {
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "pt-BR,pt;q=0.9",
    ...extraHeaders,
  };
  if (ua !== null) {
    headers["User-Agent"] = ua;
  }
  const req = new Request(url, { headers });
  Object.defineProperty(req, "cf", { value: cf });
  return req;
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lancepro-worker-test-"));
  for (const file of ["og-image.ts", "index.ts"]) {
    const src = fs.readFileSync(path.join(srcDir, file), "utf8");
    const out = ts.transpileModule(src, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        removeComments: false,
      },
      reportDiagnostics: true,
    });
    assert.equal(out.diagnostics?.length || 0, 0, `transpile error in ${file}`);
    fs.writeFileSync(path.join(tmpDir, file.replace(/\.ts$/, ".js")), out.outputText, "utf8");
  }
  mod = await import(pathToFileURL(path.join(tmpDir, "index.js")).href);
});

after(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe("Meta, Facebook, Muse & WhatsApp crawlers", () => {
  const metaUas = [
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)",
    "meta-externalads/1.1",
    "meta-externalagent/1.1",
    "meta-externalfetcher/1.1",
    "FacebookBot",
    "Facebot",
    "facebookcatalog/1.0",
    "facebookexternalua",
    "HatchFeed/1.0 (+https://agent.meta.ai; link preview)",
    "facebookplatform/1.0",
    "facebooksecurity/1.0",
    "facebookscraper/1.0",
    "meta-inspector/1.0",
    "visionutils/0.2",
    "WhatsApp/2.24.1",
  ];

  for (const ua of metaUas) {
    it(`bloqueia e serve HTML estático para: ${ua}`, () => {
      const req = makeReq(ua);
      assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD, `score baixo para ${ua}`);
      assert.equal(mod.isAutomatedApiClient(req), true, `isAutomatedApiClient=false para ${ua}`);
    });
  }

  for (const asn of [32934, 63293, 54115, 149642]) {
    it(`bloqueia ASN oficial da Meta (${asn}) mesmo com UA de Chrome e cookie de sessão`, () => {
      const req = makeReq(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        {
          "Sec-Fetch-Mode": "navigate",
          "Sec-Ch-Ua": '"Chromium";v="131"',
          Cookie: "__Host-lp_session=fake",
        },
        { country: "BR", httpProtocol: "HTTP/2", asn, asOrganization: "Meta Platforms, Inc." }
      );
      assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD);
      assert.equal(mod.isAutomatedApiClient(req), true);
    });
  }
});

describe("Agentes de IA, crawlers especiais do Google, previewers e monitores", () => {
  const extraUas = [
    "ChatGPT-User/1.0",
    "OAI-SearchBot/1.0",
    "Claude-User/1.0",
    "Claude-Web/1.0",
    "Perplexity-User/1.0",
    "MistralAI-User/1.0",
    "Google-Extended",
    "Google-CloudVertexBot",
    "GoogleOther",
    "AdsBot-Google (+http://www.google.com/adsbot.html)",
    "Mediapartners-Google",
    "Storebot-Google",
    "Google-Safety",
    "Google-InspectionTool",
    "Google-Read-Aloud",
    "APIs-Google",
    "FeedFetcher-Google",
    "Snapchat/12.0",
    "Pinterest/0.2",
    "vkShare",
    "GTmetrix",
    "Pingdom.com_bot_version_1.4",
    "StatusCake",
    "Datadog/Synthetics",
    "W3C_Validator",
    "curl/8.4.0",
    "python-requests/2.31.0",
    "Playwright/1.49",
  ];

  for (const ua of extraUas) {
    it(`captura: ${ua}`, () => {
      const req = makeReq(ua);
      assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD, `score baixo para ${ua}`);
      assert.equal(mod.isAutomatedApiClient(req), true, `isAutomatedApiClient=false para ${ua}`);
    });
  }
});

describe("Datacenters, falsificação de cabeçalhos e exceção VPN autenticada", () => {
  it("captura acesso anônimo vindo de ASN de datacenter (AWS 16509)", () => {
    const req = makeReq(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 16509, asOrganization: "Amazon.com, Inc." }
    );
    assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(req), true);
  });

  it("captura acesso anônimo vindo de provedor cloud por organização (Contabo)", () => {
    const req = makeReq(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 99999, asOrganization: "Contabo GmbH" }
    );
    assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(req), true);
  });

  it("captura script falsificando Chrome sem Sec-Fetch-Mode nem Accept text/html", () => {
    const req = makeReq(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      { Accept: "*/*" },
      { country: "BR", httpProtocol: "HTTP/1.1", asn: 28573, asOrganization: "CLARO S.A." }
    );
    assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD);
  });

  it("captura requisição sem User-Agent e HeadlessChrome via Sec-Ch-Ua", () => {
    const noUa = makeReq(null);
    assert.ok(mod.computeBotScore(noUa) >= mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(noUa), true);

    const headless = makeReq(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"HeadlessChrome";v="131"' }
    );
    assert.ok(mod.computeBotScore(headless) >= mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(headless), true);
  });

  it("libera usuário autenticado (__Host-lp_session) em VPN/datacenter se for navegador real", () => {
    const req = makeReq(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      {
        "Sec-Fetch-Mode": "navigate",
        "Sec-Ch-Ua": '"Chromium";v="131"',
        Cookie: "__Host-lp_session=abc123session",
      },
      { country: "BR", httpProtocol: "HTTP/2", asn: 16509, asOrganization: "Amazon.com, Inc." }
    );
    assert.ok(mod.computeBotScore(req) < mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(req), false);
  });

  it("continua bloqueando bot declarado mesmo que envie cookie de sessão", () => {
    const req = makeReq("facebookexternalua", { Cookie: "__Host-lp_session=abc123session" });
    assert.ok(mod.computeBotScore(req) >= mod.THRESHOLD);
    assert.equal(mod.isAutomatedApiClient(req), true);
  });
});

describe("Navegadores reais, WebViews e calibragem HTTP/1.1", () => {
  const realUsers = [
    [
      "Chrome Desktop BR",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "Chrome Android BR",
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/3", asn: 26599, asOrganization: "TELEFONICA BRASIL S.A" },
    ],
    [
      "Safari iPhone BR",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
      { "Sec-Fetch-Mode": "navigate" },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "Instagram iPhone BR",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 336.0.0.29.97 (iPhone15,2; iOS 17_5; pt_BR)",
      { "Sec-Fetch-Mode": "navigate" },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "Instagram Android BR",
      "Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 336.0.0.35.90",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "Facebook FBAN iPhone BR",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21F79 [FBAN/FBIOS;FBAV/470.0.0.30.109;FBBV/612345678]",
      { "Sec-Fetch-Mode": "navigate" },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "TikTok BytedanceWebview Android BR",
      "Mozilla/5.0 (Linux; Android 13; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 BytedanceWebview/d8a21c6",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." },
    ],
    [
      "Provedor regional brasileiro METANET",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' },
      { country: "BR", httpProtocol: "HTTP/2", asn: 263333, asOrganization: "METANET TELECOM LTDA" },
    ],
    [
      "Navegador real estrangeiro em proxy corporativo HTTP/1.1 (calibrado para 55 < 60)",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      {
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Ch-Ua": '"Chromium";v="131"',
      },
      { country: "US", httpProtocol: "HTTP/1.1", asn: 7922, asOrganization: "Comcast Cable Communications" },
    ],
  ];

  for (const [label, ua, hdrs, cf] of realUsers) {
    it(`permite: ${label}`, () => {
      const req = makeReq(ua, hdrs, cf);
      const score = mod.computeBotScore(req);
      assert.ok(score < mod.THRESHOLD, `falso positivo (${score}) para ${label}`);
      assert.equal(mod.isAutomatedApiClient(req), false, `apiBlk=true para ${label}`);
    });
  }
});

describe("Pipeline fetch() — garantia de ZERO chamadas à VPS para bots", () => {
  const env = {
    SITE_ORIGIN: "https://globalnexus.sbs",
    BRAND_NAME: "Lance Pro",
    OG_IMAGE_PATH: "/og-image.png",
  };
  const ctx = {
    waitUntil() {},
    passThroughOnException() {},
  };

  async function callWorker(req) {
    let originCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      originCalls += 1;
      return new Response("ORIGIN_OK", { status: 200 });
    };
    try {
      const res = await mod.default.fetch(req, env, ctx);
      return { res, originCalls };
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  for (const ua of [
    "AdsBot-Google-Mobile",
    "meta-externalads/1.1",
    "HatchFeed/1.0 (+https://agent.meta.ai; link preview)",
    "ChatGPT-User/1.0",
    "adidxbot/2.0",
    "BingPreview/1.0b",
    "facebookexternalua",
  ]) {
    it(`GET / e HEAD / retornam HTML estático com 0 chamadas à VPS e sem x-edge-crawler: ${ua}`, async () => {
      const rGet = await callWorker(makeReq(ua));
      assert.equal(rGet.originCalls, 0);
      assert.equal(rGet.res.status, 200);
      assert.equal(rGet.res.headers.get("x-edge-crawler"), null);
      const body = await rGet.res.text();
      assert.match(body, /<h1>Lance Pro — Disputas ao vivo<\/h1>/);

      const reqHead = new Request("https://globalnexus.sbs/leiloes", {
        method: "HEAD",
        headers: { "User-Agent": ua },
      });
      Object.defineProperty(reqHead, "cf", { value: { country: "BR", httpProtocol: "HTTP/2" } });
      const rHead = await callWorker(reqHead);
      assert.equal(rHead.originCalls, 0);
      assert.equal(rHead.res.status, 200);
      assert.equal((await rHead.res.text()).length, 0);
    });
  }

  it("bloqueia métodos não-GET/HEAD de bots (POST/DELETE) com 403 e 0 chamadas à VPS", async () => {
    for (const method of ["POST", "DELETE"]) {
      const req = new Request("https://globalnexus.sbs/", {
        method,
        headers: { "User-Agent": "AdsBot-Google" },
      });
      Object.defineProperty(req, "cf", { value: { country: "US", httpProtocol: "HTTP/2" } });
      const { res, originCalls } = await callWorker(req);
      assert.equal(originCalls, 0);
      assert.equal(res.status, 403);
    }
  });

  it("bloqueia estáticos (.svg/.ico/.xml), /_next/*, /api/* e WebSocket de bots com 403 e 0 chamadas à VPS", async () => {
    const blockedUrls = [
      ["https://globalnexus.sbs/products/iphone-17-pro-max.svg", {}],
      ["https://globalnexus.sbs/favicon.ico", {}],
      ["https://globalnexus.sbs/sitemap.xml", {}],
      ["https://globalnexus.sbs/_next/static/chunk.js", {}],
      ["https://globalnexus.sbs/api/auctions", {}],
      ["https://globalnexus.sbs/ws", { Upgrade: "websocket" }],
    ];
    for (const [url, extra] of blockedUrls) {
      const { res, originCalls } = await callWorker(makeReq("meta-externalads/1.1", extra, { country: "US", httpProtocol: "HTTP/2" }, url));
      assert.equal(originCalls, 0, `origin chamado para ${url}`);
      assert.equal(res.status, 403, `status inesperado para ${url}`);
    }
  });

  it("serve /og-image.png e /robots.txt com 200 e 0 chamadas à VPS", async () => {
    const rOg = await callWorker(makeReq("facebookexternalhit/1.1", {}, { country: "US", httpProtocol: "HTTP/2" }, "https://globalnexus.sbs/og-image.png"));
    assert.equal(rOg.originCalls, 0);
    assert.equal(rOg.res.status, 200);
    assert.equal(rOg.res.headers.get("content-type"), "image/png");

    const rRobots = await callWorker(makeReq("GPTBot/1.0", {}, { country: "US", httpProtocol: "HTTP/2" }, "https://globalnexus.sbs/robots.txt"));
    assert.equal(rRobots.originCalls, 0);
    assert.equal(rRobots.res.status, 200);
    assert.match(await rRobots.res.text(), /\/arquivo-interno/);
  });

  it("webhook PIX: recusa GET (405, 0 chamadas à VPS) e preserva POST mesmo de datacenter", async () => {
    const rGet = await callWorker(makeReq("curl/8.0", {}, { country: "US", httpProtocol: "HTTP/2" }, "https://globalnexus.sbs/api/webhooks/payments/veno"));
    assert.equal(rGet.originCalls, 0);
    assert.equal(rGet.res.status, 405);

    const reqPost = new Request("https://globalnexus.sbs/api/webhooks/payments/veno", {
      method: "POST",
      headers: { "User-Agent": "axios/1.7" },
    });
    Object.defineProperty(reqPost, "cf", { value: { country: "US", httpProtocol: "HTTP/2", asn: 16509, asOrganization: "Amazon.com, Inc." } });
    const rPost = await callWorker(reqPost);
    assert.equal(rPost.originCalls, 1);
    assert.equal(rPost.res.status, 200);
  });

  it("permite navegador real BR em /, estático (.svg) e WebSocket (/ws)", async () => {
    const chromeHdrs = { "Sec-Fetch-Mode": "navigate", "Sec-Ch-Ua": '"Chromium";v="131"' };
    for (const [url, extra] of [
      ["https://globalnexus.sbs/", chromeHdrs],
      ["https://globalnexus.sbs/products/iphone-17-pro-max.svg", { ...chromeHdrs, Accept: "image/svg+xml" }],
      ["https://globalnexus.sbs/ws", { ...chromeHdrs, Upgrade: "websocket" }],
    ]) {
      const { res, originCalls } = await callWorker(makeReq("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", extra, { country: "BR", httpProtocol: "HTTP/2", asn: 28573, asOrganization: "CLARO S.A." }, url));
      assert.equal(originCalls, 1, `origin não chamado para ${url}`);
      assert.equal(res.status, 200);
    }
  });
});
