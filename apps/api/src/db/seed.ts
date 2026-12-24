import crypto from "node:crypto";
import { pool } from "./pool.js";
import { hashPassword } from "../services/auth.service.js";

const SEED_USERS = [
  {
    name: "Maycon Admin",
    username: "admin",
    email: "admin@lanceplay.local",
    phone: "11999990001",
    cpf: "11144477735",
    state: "SP",
    password: process.env.ADMIN_PASSWORD || "Admin@123",
    role: "admin",
    paid_tokens: 150,
    bonus_tokens: 30,
    courtesy_tokens: 20,
    rebuy_points: 650,
    cpf_verified: true,
  },
  {
    name: "Cliente Demo",
    username: "clientedemo",
    email: "cliente@lanceplay.local",
    phone: "11988880002",
    cpf: "52998224725",
    state: "SP",
    password: process.env.DEMO_CLIENT_PASSWORD || "Cliente@123",
    role: "user",
    paid_tokens: 40,
    bonus_tokens: 10,
    courtesy_tokens: 0,
    rebuy_points: 240,
    cpf_verified: true,
  },
  {
    name: "Ana Oliveira",
    username: "ana_sp",
    email: "ana.synth@lanceplay.local",
    phone: "11977770003",
    cpf: "12345678909",
    state: "SP",
    password: "Synth@123",
    role: "user",
    paid_tokens: 80,
    bonus_tokens: 0,
    courtesy_tokens: 0,
    rebuy_points: 180,
    cpf_verified: true,
  },
  {
    name: "Carlos Ferreira",
    username: "carlos_mg",
    email: "carlos.synth@lanceplay.local",
    phone: "31966660004",
    cpf: "98765432100",
    state: "MG",
    password: "Synth@123",
    role: "user",
    paid_tokens: 80,
    bonus_tokens: 0,
    courtesy_tokens: 0,
    rebuy_points: 120,
    cpf_verified: true,
  },
  {
    name: "Bruna Martins",
    username: "bruna_pr",
    email: "bruna.synth@lanceplay.local",
    phone: "41955550005",
    cpf: "45678912302",
    state: "PR",
    password: "Synth@123",
    role: "user",
    paid_tokens: 60,
    bonus_tokens: 0,
    courtesy_tokens: 0,
    rebuy_points: 90,
    cpf_verified: true,
  },
  {
    name: "Marcos Ribeiro",
    username: "marcos_ba",
    email: "marcos.synth@lanceplay.local",
    phone: "71944440006",
    cpf: "74185296304",
    state: "BA",
    password: "Synth@123",
    role: "user",
    paid_tokens: 60,
    bonus_tokens: 0,
    courtesy_tokens: 0,
    rebuy_points: 60,
    cpf_verified: true,
  },
];

const SEED_PACKAGES = [
  { name: "Inicial", price_cents: 2000, paid_tokens: 20, bonus_tokens: 0, highlight: false, sort_order: 1 },
  { name: "Popular", price_cents: 5000, paid_tokens: 50, bonus_tokens: 10, highlight: false, sort_order: 2 },
  { name: "Turbo", price_cents: 10000, paid_tokens: 100, bonus_tokens: 30, highlight: true, sort_order: 3 },
  { name: "Máximo", price_cents: 20000, paid_tokens: 200, bonus_tokens: 80, highlight: false, sort_order: 4 },
];

const SEED_REBUY_PACKAGES = [
  { name: "Inicial", points_cost: 200, lances_granted: 20, sort_order: 1 },
  { name: "Popular", points_cost: 500, lances_granted: 60, sort_order: 2 },
  { name: "Turbo", points_cost: 1000, lances_granted: 130, sort_order: 3 },
  { name: "Máximo", points_cost: 2000, lances_granted: 280, sort_order: 4 },
];

const SEED_SETTINGS: Record<string, unknown> = {
  demo_mode: false,
  require_pix_verified_for_live_bid: true,
  winner_payment_hours: 48,
  bid_consumption_order: "paid_first",
  brl_reserve_pct: 30,
};

const SEED_PRODUCTS = [
  {
    name: "iPhone 17 Pro Max 256GB",
    slug: "iphone-17-pro-max",
    description: "Apple iPhone 17 Pro Max 256GB lacrado, câmera tripla Pro, tela 6.9\" OLED 120Hz, nota fiscal e garantia de 1 ano.",
    images: ["/products/iphone-17-pro-max.svg"],
    retail_price_cents: 1129900,
    cost_cents: 849900,
    stock: 2,
    always_on: false,
  },
  {
    name: "PlayStation 5 Slim 1TB + Controle",
    slug: "ps5-slim",
    description: "Console Sony PlayStation 5 Slim 1TB com DualSense sem fio. Produto novo, lacrado, com nota fiscal.",
    images: ["/products/ps5-slim.svg"],
    retail_price_cents: 429900,
    cost_cents: 329900,
    stock: 2,
    always_on: false,
  },
  {
    name: "Smart TV 55\" 4K QLED Samsung",
    slug: "smart-tv-55-qled",
    description: "Smart TV Samsung 55\" QLED 4K com processador AI, HDR10+, design fino e Alexa integrada.",
    images: ["/products/smart-tv-55-qled.svg"],
    retail_price_cents: 349900,
    cost_cents: 269900,
    stock: 1,
    always_on: false,
  },
  {
    name: "Air Fryer Oven Philco 16L",
    slug: "air-fryer-oven-16l",
    description: "Fritadeira elétrica Air Fryer Oven 16 litros com painel digital, cesto removível e 2 bandejas.",
    images: ["/products/air-fryer-oven-16l.svg"],
    retail_price_cents: 69900,
    cost_cents: 47900,
    stock: 3,
    always_on: false,
  },
  {
    name: "JBL Boombox 3 Wi-Fi Bluetooth",
    slug: "jbl-boombox-3",
    description: "Caixa de som portátil JBL Boombox 3 com graves potentes, IP67 à prova d'água e bateria de 24h.",
    images: ["/products/jbl-boombox-3.svg"],
    retail_price_cents: 289900,
    cost_cents: 215000,
    stock: 1,
    always_on: false,
  },
  {
    name: "MacBook Air M4 13\" 256GB",
    slug: "macbook-air-m4",
    description: "Apple MacBook Air 13\" com chip M4, 16GB RAM, 256GB SSD e até 18 horas de bateria.",
    images: ["/products/macbook-air-m4.svg"],
    retail_price_cents: 1099900,
    cost_cents: 899900,
    stock: 0,
    always_on: false,
  },
  {
    name: "Apple AirPods Pro (2ª geração)",
    slug: "airpods-pro-2",
    description: "Fones sem fio com cancelamento ativo de ruído, áudio espacial e estojo MagSafe USB-C.",
    images: ["/products/airpods-pro-2.svg"],
    retail_price_cents: 219900,
    cost_cents: 159900,
    stock: 1,
    always_on: false,
  },
  {
    name: "Nespresso Vertuo Pop + 12 Cápsulas",
    slug: "nespresso-vertuo-pop",
    description: "Cafeteira Nespresso Vertuo Pop automática com tecnologia Centrifusion e 4 tamanhos de xícara.",
    images: ["/products/nespresso-vertuo-pop.svg"],
    retail_price_cents: 59900,
    cost_cents: 38900,
    stock: 2,
    always_on: false,
  },
  {
    name: "Robô Aspirador Xiaomi S20",
    slug: "robo-aspirador-xiaomi",
    description: "Robô aspirador e passa-pano inteligente com mapeamento a laser LDS e sucção de 5000Pa.",
    images: ["/products/robo-aspirador-xiaomi.svg"],
    retail_price_cents: 189900,
    cost_cents: 139900,
    stock: 1,
    always_on: false,
  },
  {
    name: "Nintendo Switch OLED 64GB",
    slug: "nintendo-switch-oled",
    description: "Console Nintendo Switch OLED com tela vibrante de 7\", Joy-Con brancos e dock com porta LAN.",
    images: ["/products/nintendo-switch-oled.svg"],
    retail_price_cents: 239900,
    cost_cents: 185000,
    stock: 0,
    always_on: false,
  },
  {
    name: "Samsung Galaxy Watch 7 44mm",
    slug: "galaxy-watch-7",
    description: "Smartwatch Samsung Galaxy Watch 7 com GPS duplo, monitoramento de sono, ECG e Galaxy AI.",
    images: ["/products/galaxy-watch-7.svg"],
    retail_price_cents: 169900,
    cost_cents: 119900,
    stock: 0,
    always_on: false,
  },
  {
    name: "Climatizador de Ar Oster 4 em 1",
    slug: "climatizador-oster-4-em-1",
    description: "Climatizador portátil Oster 4 em 1 com reservatório amplo, controle remoto e baixo consumo.",
    images: ["/products/climatizador-oster-4-em-1.svg"],
    retail_price_cents: 89900,
    cost_cents: 59900,
    stock: 2,
    always_on: false,
  },
];

async function seed() {
  console.log("[seed] seeding users...");
  const userIds = new Map<string, string>();
  for (const u of SEED_USERS) {
    const existing = await pool.query("SELECT id FROM users WHERE email = $1", [
      u.email,
    ]);
    if (existing.rowCount && existing.rowCount > 0) {
      userIds.set(u.username, String(existing.rows[0].id));
      continue;
    }
    const passwordHash = await hashPassword(u.password);
    const ins = await pool.query(
      `INSERT INTO users (
         name, username, email, phone, cpf, state, password_hash, role,
         paid_tokens, bonus_tokens, courtesy_tokens, rebuy_points, cpf_verified, referral_code
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING id`,
      [
        u.name,
        u.username,
        u.email,
        u.phone,
        u.cpf,
        u.state,
        passwordHash,
        u.role,
        u.paid_tokens,
        u.bonus_tokens,
        u.courtesy_tokens,
        u.rebuy_points,
        u.cpf_verified,
        u.username,
      ]
    );
    userIds.set(u.username, String(ins.rows[0].id));
  }

  console.log("[seed] seeding bid packages & rebuy packages...");
  for (const pkg of SEED_PACKAGES) {
    await pool.query(
      `INSERT INTO bid_packages (name, price_cents, paid_tokens, bonus_tokens, highlight, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (name) DO UPDATE SET
         price_cents = EXCLUDED.price_cents,
         paid_tokens = EXCLUDED.paid_tokens,
         bonus_tokens = EXCLUDED.bonus_tokens,
         highlight = EXCLUDED.highlight,
         sort_order = EXCLUDED.sort_order`,
      [
        pkg.name,
        pkg.price_cents,
        pkg.paid_tokens,
        pkg.bonus_tokens,
        pkg.highlight,
        pkg.sort_order,
      ]
    );
  }

  for (const rp of SEED_REBUY_PACKAGES) {
    await pool.query(
      `INSERT INTO rebuy_packages (name, points_cost, lances_granted, sort_order)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (name) DO UPDATE SET
         points_cost = EXCLUDED.points_cost,
         lances_granted = EXCLUDED.lances_granted,
         sort_order = EXCLUDED.sort_order`,
      [rp.name, rp.points_cost, rp.lances_granted, rp.sort_order]
    );
  }

  console.log("[seed] seeding platform settings...");
  for (const [key, value] of Object.entries(SEED_SETTINGS)) {
    await pool.query(
      `INSERT INTO platform_settings (key, value)
       VALUES ($1, $2)
       ON CONFLICT (key) DO NOTHING`,
      [key, JSON.stringify(value)]
    );
  }

  console.log("[seed] seeding products...");
  const productIds = new Map<string, string>();
  for (const p of SEED_PRODUCTS) {
    const res = await pool.query(
      `INSERT INTO products (
         name, slug, description, images, retail_price_cents, cost_cents,
         stock, rebuy_price_points, active, always_on
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9)
       ON CONFLICT (slug) DO UPDATE SET
         name = EXCLUDED.name,
         images = EXCLUDED.images
       RETURNING id`,
      [
        p.name,
        p.slug,
        p.description,
        JSON.stringify(p.images),
        p.retail_price_cents,
        p.cost_cents,
        p.stock,
        Math.round(p.retail_price_cents / 10),
        p.always_on,
      ]
    );
    productIds.set(p.slug, String(res.rows[0].id));
  }

  // Ensure initial auctions exist
  const aucCountRes = await pool.query("SELECT COUNT(*)::int AS cnt FROM auctions");
  if (Number(aucCountRes.rows[0]?.cnt || 0) === 0) {
    console.log("[seed] seeding initial auctions & bid history...");
    const anaId = userIds.get("ana_sp")!;
    const carlosId = userIds.get("carlos_mg")!;
    const brunaId = userIds.get("bruna_pr")!;
    const marcosId = userIds.get("marcos_ba")!;

    const liveDefs = [
      { slug: "iphone-17-pro-max", priceCents: 68, bids: [anaId, carlosId, brunaId, anaId] },
      { slug: "ps5-slim", priceCents: 42, bids: [marcosId, anaId, carlosId] },
    ];

    for (const def of liveDefs) {
      const pid = productIds.get(def.slug)!;
      const lastBidder = def.bids[def.bids.length - 1];
      const auc = await pool.query(
        `INSERT INTO auctions (
           product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
           timer_seconds, time_tbd, starts_at, ends_at, bid_count, last_bidder_id
         ) VALUES (
           $1, 'live', $2, 1, 1, 15, FALSE, NOW() - INTERVAL '5 minutes',
           NOW() + INTERVAL '15 minutes', $3, $4
         ) RETURNING id`,
        [pid, def.priceCents, def.priceCents, lastBidder]
      );
      const auctionId = String(auc.rows[0].id);
      for (let i = 0; i < def.bids.length; i++) {
        const p = def.priceCents - (def.bids.length - 1 - i);
        await pool.query(
          `INSERT INTO bids (auction_id, user_id, price_cents, token_bucket, source, idempotency_key)
           VALUES ($1, $2, $3, 'paid', 'manual', $4)`,
          [auctionId, def.bids[i], p, `seed-live-${auctionId}-${i}-${crypto.randomUUID()}`]
        );
      }
    }

    const finishedDefs = [
      { slug: "air-fryer-oven-16l", priceCents: 11, winnerId: anaId, hoursAgo: 4, status: "delivered", carrier: "Correios SEDEX", tracking: "SX902348129BR" },
      { slug: "jbl-boombox-3", priceCents: 60, winnerId: carlosId, hoursAgo: 18, status: "shipped", carrier: "Jadlog", tracking: "JL882130445BR" },
      { slug: "smart-tv-55-qled", priceCents: 147, winnerId: brunaId, hoursAgo: 36, status: "delivered", carrier: "Azul Cargo", tracking: "AZ774129003BR" },
      { slug: "airpods-pro-2", priceCents: 38, winnerId: marcosId, hoursAgo: 52, status: "delivered", carrier: "Correios PAC", tracking: "PC441209887BR" },
    ];

    for (const def of finishedDefs) {
      const pid = productIds.get(def.slug)!;
      const auc = await pool.query(
        `INSERT INTO auctions (
           product_id, status, price_cents, bid_increment_cents, bid_cost_tokens,
           timer_seconds, time_tbd, starts_at, ends_at, finished_at, bid_count,
           last_bidder_id, winner_id
         ) VALUES (
           $1, 'finished', $2, 1, 1, 15, FALSE,
           NOW() - make_interval(hours => $3 + 1),
           NOW() - make_interval(hours => $3),
           NOW() - make_interval(hours => $3),
           $4, $5, $5
         ) RETURNING id`,
        [pid, def.priceCents, def.hoursAgo, def.priceCents, def.winnerId]
      );
      const auctionId = String(auc.rows[0].id);
      await pool.query(
        `INSERT INTO shipments (auction_id, source, product_id, user_id, status, carrier, tracking_code)
         VALUES ($1, 'auction_win', $2, $3, $4, $5, $6)`,
        [auctionId, pid, def.winnerId, def.status, def.carrier, def.tracking]
      );
    }

    const scheduledSlugs = [
      "macbook-air-m4",
      "nespresso-vertuo-pop",
      "robo-aspirador-xiaomi",
      "nintendo-switch-oled",
      "galaxy-watch-7",
      "climatizador-oster-4-em-1",
    ];
    for (const slug of scheduledSlugs) {
      const pid = productIds.get(slug)!;
      await pool.query(
        `INSERT INTO auctions (product_id, status, timer_seconds, bid_increment_cents, bid_cost_tokens, time_tbd)
         VALUES ($1, 'scheduled', 15, 1, 1, TRUE)`,
        [pid]
      );
    }
  }

  // Seed 2 approved sample reviews for social proof
  const deliveredShipments = await pool.query(
    `SELECT id, user_id, auction_id FROM shipments WHERE status = 'delivered' LIMIT 2`
  );
  const sampleComments = [
    "Chegou lacrado com nota fiscal em 4 dias úteis. Experiência incrível e super transparente!",
    "Acompanhei o rastreio certinho desde o pagamento do arremate. Produto 100% original.",
  ];
  for (let i = 0; i < deliveredShipments.rows.length; i++) {
    const s = deliveredShipments.rows[i];
    await pool.query(
      `INSERT INTO reviews (user_id, shipment_id, auction_id, rating, comment, status)
       VALUES ($1, $2, $3, 5, $4, 'approved')
       ON CONFLICT (shipment_id) DO NOTHING`,
      [s.user_id, s.id, s.auction_id, sampleComments[i]]
    );
  }

  console.log("[seed] done! (Admin is seeded via hashed scrypt password — run npm run seed:admin to rotate.)");
}

seed()
  .then(async () => {
    await pool.end();
  })
  .catch(async (err) => {
    console.error("[seed] failed:", err);
    await pool.end();
    process.exit(1);
  });
