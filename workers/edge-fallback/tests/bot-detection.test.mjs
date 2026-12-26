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
