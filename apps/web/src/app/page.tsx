"use client";

import {
  discountPercent,
  formatBrlFromCents,
  type AuctionDto,
  type PackageDto,
  type ProductDto,
  type ReviewDto,
  type WsAuctionMessage,
} from "@lances/shared";
import {
  ArrowRight,
  BadgeCheck,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  Gavel,
  Gift,
  Headphones,
  Loader2,
  PackageCheck,
  PlayCircle,
  QrCode,
  Quote,
  ShieldCheck,
  Star,
  Timer,
  Trophy,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuctionCard, initialsOf, useRemainingMs } from "@/components/AuctionCard";
import { InteractiveSimulator } from "@/components/InteractiveSimulator";
import { ProofVideoButton } from "@/components/ProofVideoButton";
import { useAuctionWs } from "@/hooks/use-auction-ws";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

interface TransparencyStats {
  registered: number;
  players: number;
  bids: number;
  auctionsWon: number;
  delivered: number;
  live: number;
  savedCents: number;
}

/** A seção de números só aparece quando já há arremates suficientes para mostrar. */
const MIN_WINS_FOR_STATS = 3;

const TRUST_ITEMS: { icon: LucideIcon; label: string }[] = [
  { icon: ShieldCheck, label: "1 conta por CPF" },
  { icon: PackageCheck, label: "Produtos novos e lacrados" },
  { icon: QrCode, label: "Pagamento via PIX" },
  { icon: FileCheck2, label: "Nota fiscal e garantia" },
  { icon: PlayCircle, label: "Envio registrado em vídeo" },
  { icon: Gift, label: "Loja de Recompra" },
  { icon: Headphones, label: "Atendimento dedicado" },
];

const DIFFERENTIALS: { icon: LucideIcon; title: string; desc: string }[] = [
  {
    icon: ShieldCheck,
    title: "Uma conta por pessoa",
    desc: "Cadastro com CPF e validação na primeira recarga via PIX. Ninguém joga com várias contas.",
  },
  {
    icon: PackageCheck,
    title: "Novo e lacrado",
    desc: "Nada usado ou recondicionado. O produto sai lacrado, na caixa original, direto para o seu endereço.",
  },
  {
    icon: QrCode,
    title: "PIX confirmado pelo banco",
    desc: "Recargas e pagamento do arremate via PIX. Os lances caem na carteira assim que o banco confirma.",
  },
  {
    icon: FileCheck2,
    title: "Nota fiscal e garantia",
    desc: "Todo produto acompanha nota fiscal e a garantia oficial do fabricante.",
  },
  {
    icon: PlayCircle,
    title: "Envio comprovado",
    desc: "Cada envio é gravado em vídeo e fica disponível para qualquer pessoa conferir.",
  },
  {
    icon: Gift,
    title: "Loja de Recompra",
    desc: "Se a disputa encerrar sem vencedor, cada 10 lances pagos usados nela viram 1 ponto para trocar por lances ou produtos.",
  },
];

function buildFaqs(minPackageCents: number | null) {
  const fromPrice = minPackageCents ? ` Os pacotes começam em ${formatBrlFromCents(minPackageCents)}.` : "";
  return [
    {
      q: "Quanto custa participar?",
      a: `O cadastro é gratuito. Cada lance custa R$ 1,00 em créditos de lances, comprados em pacotes via PIX.${fromPrice}`,
    },
    {
      q: "Como funcionam as disputas de centavos?",
      a: "Cada lance consome 1 lance da sua carteira, aumenta o valor do produto em R$ 0,01 e reinicia o cronômetro. Quem estiver com o último lance quando o tempo zerar arremata o produto por aquele valor.",
    },
    {
      q: "Existe garantia de arremate?",
      a: "Não. Vence quem estiver com o último lance quando o relógio zerar. Defina um limite para você e participe com responsabilidade.",
    },
    {
      q: "O valor do arremate inclui os lances?",
      a: "Não. Os lances são créditos usados para disputar. Quem arremata paga à parte o valor final do produto, via PIX, e então o envio é liberado.",
    },
    {
      q: "Por que a primeira recarga precisa ser via PIX?",
      a: "O PIX confirma que a conta bancária pertence ao mesmo CPF do cadastro. É assim que garantimos uma conta por pessoa e disputas justas.",
    },
    {
      q: "Os produtos são novos e têm nota fiscal?",
      a: "Sim! Todos os produtos são novos, lacrados e enviados diretamente para o endereço do vencedor com nota fiscal e garantia oficial do fabricante.",
    },
    {
      q: "Como recebo o produto?",
      a: "Depois do pagamento do arremate, o produto é enviado para o endereço da sua conta. O envio é gravado em vídeo e você acompanha tudo em Minha conta.",
    },
    {
      q: "E se eu der lances e não vencer a disputa?",
      a: "Quando alguém arremata, a disputa se encerra e os lances usados não geram pontos nem reembolso. Se a disputa encerrar sem vencedor, cada 10 lances pagos usados nela viram 1 ponto de recompra para futuros resgates.",
    },
  ];
}

export default function HomePage() {
  const router = useRouter();
  const { user, updateTokens } = useAuth();
  const [live, setLive] = useState<AuctionDto[]>([]);
  const [calendar, setCalendar] = useState<ProductDto[]>([]);
  const [stats, setStats] = useState<TransparencyStats | null>(null);
  const [winners, setWinners] = useState<AuctionDto[]>([]);
  const [reviews, setReviews] = useState<ReviewDto[]>([]);
  const [minPackageCents, setMinPackageCents] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [biddingId, setBiddingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "error" | "ok"; msg: string } | null>(
    null
  );

  const loadData = useCallback(async () => {
    try {
      const [aucRes, calRes, transRes] = await Promise.all([
        apiFetch<{ live: AuctionDto[] }>("/api/auctions"),
        apiFetch<{ products: ProductDto[] }>("/api/prize-calendar"),
        apiFetch<{ stats: TransparencyStats; winners: AuctionDto[] }>("/api/transparency"),
      ]);
      setLive(aucRes.live);
      setCalendar(calRes.products.slice(0, 8));
      setStats(transRes.stats);
      setWinners(transRes.winners);
    } catch {
      // ignore initial transient error
    } finally {
      setLoaded(true);
    }
    // Blocos secundários: uma falha aqui não derruba o resto da página.
    apiFetch<{ reviews: ReviewDto[] }>("/api/reviews")
      .then((r) => setReviews(r.reviews.slice(0, 6)))
      .catch(() => {});
    apiFetch<{ packages: PackageDto[] }>("/api/packages")
      .then((r) => {
        const prices = r.packages.filter((p) => p.active).map((p) => p.priceCents);
        setMinPackageCents(prices.length ? Math.min(...prices) : null);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleWsMessage = useCallback((msg: WsAuctionMessage) => {
    const updated = msg.auction;
    setLive((prev) => {
      const exists = prev.some((a) => a.id === updated.id);
      if (updated.status === "live") {
        return exists
          ? prev.map((a) => (a.id === updated.id ? updated : a))
          : [updated, ...prev];
      }
      return prev.filter((a) => a.id !== updated.id);
    });
    // Encerrou com vencedor: recarrega arrematados e números.
    if (updated.status === "finished" && updated.winnerId) {
      apiFetch<{ stats: TransparencyStats; winners: AuctionDto[] }>("/api/transparency")
        .then((r) => {
          setStats(r.stats);
          setWinners(r.winners);
        })
        .catch(() => {});
    }
  }, []);

  const { clockOffsetMs } = useAuctionWs({
    sub: "all",
    onMessage: handleWsMessage,
    onReconnect: loadData,
  });

  const handleBid = async (auctionId: string) => {
    if (!user) {
      router.push(`/entrar?next=/leilao/${auctionId}`);
      return;
    }
    setBiddingId(auctionId);
    setToast(null);
    try {
      const res = await apiFetch<{
        auction: AuctionDto;
        tokens: typeof user.tokens;
      }>(`/api/auctions/${auctionId}/bid`, {
        method: "POST",
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      updateTokens(res.tokens);
      setLive((prev) =>
        prev.map((a) => (a.id === auctionId ? res.auction : a))
      );
      setToast({ type: "ok", msg: "Lance confirmado! Você está na frente." });
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        router.push("/fichas");
        return;
      }
      setToast({
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao dar lance",
      });
    } finally {
      setBiddingId(null);
    }
  };

  const spotlightLive = live[0] ?? null;
  const spotlightWon = !spotlightLive ? winners.find((f) => f.proofVideoUrl) ?? winners[0] ?? null : null;
  const spotlightUpcoming = !spotlightLive && !spotlightWon ? calendar[0] ?? null : null;
  const withVideo = winners.filter((w) => w.proofVideoUrl).slice(0, 3);
  const faqs = buildFaqs(minPackageCents);
  const showStats = Boolean(stats && stats.auctionsWon >= MIN_WINS_FOR_STATS);

  return (
    <div className="space-y-16">
      {/* Bento: chamada editorial + vitrine em destaque */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 card p-7 sm:p-10 flex flex-col justify-between gap-8">
          <div className="space-y-5">
            <span className="inline-flex items-center gap-2 rounded-lg bg-royal-50 text-royal px-3 py-1 text-xs font-bold">
              <BadgeCheck className="w-4 h-4" />
              Produtos novos, lacrados e com nota fiscal
            </span>
            <h1 className="font-display font-bold text-4xl sm:text-5xl leading-[1.05] tracking-tight text-ink">
              O preço final é você
              <br />
              quem <span className="text-royal">decide no lance.</span>
            </h1>
            <p className="text-muted text-base sm:text-lg max-w-xl leading-relaxed">
              Cada lance sobe só R$ 0,01. Quando o relógio zera, o último lance leva o produto, com
              economia de até 99% e envio comprovado em vídeo.
            </p>
            <div className="flex flex-wrap gap-3">
              <Link href="/leiloes" className="btn-primary !py-3 !px-6">
                <Gavel className="w-4 h-4" />
                Ver disputas
              </Link>
              <Link href="/fichas" className="btn-secondary !py-3 !px-6">
                Recarregar lances
              </Link>
            </div>
          </div>

          <dl className="grid grid-cols-3 gap-4 border-t border-line pt-6">
            {(showStats
              ? [
                  { label: "produtos arrematados", value: stats?.auctionsWon.toLocaleString("pt-BR") ?? "—" },
                  { label: "entregas concluídas", value: stats?.delivered.toLocaleString("pt-BR") ?? "—" },
                  { label: "lances dados", value: stats?.bids.toLocaleString("pt-BR") ?? "—" },
                ]
              : [
                  { label: "por lance dado", value: "R$ 0,01" },
                  { label: "cronômetro final", value: "15s" },
                  { label: "novos com nota fiscal", value: "100%" },
                ]
            ).map((m) => (
              <div key={m.label}>
                <dd className="font-mono font-extrabold text-2xl sm:text-3xl text-ink tabular-nums">
                  {m.value}
                </dd>
                <dt className="text-[11px] sm:text-xs text-muted mt-0.5">{m.label}</dt>
              </div>
            ))}
          </dl>
        </div>

        <div className="lg:col-span-5 flex flex-col gap-4">
          <div className="flex-1 flex flex-col">
            {spotlightLive ? (
              <SpotlightLive
                auction={spotlightLive}
                clockOffsetMs={clockOffsetMs}
                bidding={biddingId === spotlightLive.id}
                isLeading={Boolean(user) && spotlightLive.lastBidderId === user?.bidderKey}
                onBid={handleBid}
              />
            ) : spotlightWon ? (
              <SpotlightWon auction={spotlightWon} />
            ) : spotlightUpcoming ? (
              <SpotlightUpcoming product={spotlightUpcoming} />
            ) : !loaded ? (
              <div className="card flex-1 min-h-[20rem] animate-pulse" />
            ) : (
              <SpotlightPlaceholder />
            )}
          </div>
          <div className="grid grid-cols-3 gap-3">
            {[
              { icon: QrCode, label: "Recarga via PIX" },
              { icon: FileCheck2, label: "Nota fiscal" },
              { icon: PlayCircle, label: "Envio em vídeo" },
            ].map((t) => (
              <div key={t.label} className="card p-3 flex flex-col items-center gap-1.5 text-center">
                <t.icon className="w-5 h-5 text-royal" />
                <span className="text-[11px] font-semibold text-ink leading-tight">{t.label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Faixa de garantias */}
      <section className="mx-[calc(50%-50vw)] border-y border-line bg-surface">
        <ul className="max-w-7xl mx-auto px-4 py-3.5 flex flex-wrap items-center justify-center lg:justify-between gap-x-6 gap-y-2.5">
          {TRUST_ITEMS.map((t) => (
            <li key={t.label} className="flex items-center gap-2 shrink-0 text-xs font-semibold text-ink whitespace-nowrap">
              <t.icon className="w-4 h-4 text-royal shrink-0" />
              {t.label}
            </li>
          ))}
        </ul>
      </section>

      {toast && (
        <div
          className={`rounded-2xl px-4 py-3 text-sm font-bold flex items-center justify-between ${
            toast.type === "ok"
              ? "bg-success-50 text-success border border-success/30"
              : "bg-danger-50 text-danger border border-danger/30"
          }`}
        >
          <span>{toast.msg}</span>
          <button type="button" onClick={() => setToast(null)} className="text-xs underline cursor-pointer">
            Fechar
          </button>
        </div>
      )}

      {/* Disputas ao vivo */}
      <section id="ao-vivo" className="space-y-5">
        <SectionHead
          title="Disputas acontecendo agora"
          hint={live.length > 0 ? `${live.length} ao vivo` : undefined}
          link={{ href: "/leiloes", label: "Todas as disputas" }}
        />
        {live.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {live.map((auction) => (
              <AuctionCard
                key={auction.id}
                auction={auction}
                clockOffsetMs={clockOffsetMs}
                currentUserId={user?.bidderKey}
                bidding={biddingId === auction.id}
                onBid={handleBid}
              />
            ))}
          </div>
        ) : (
          <div className="card p-8 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <p className="font-display font-bold text-lg text-ink">Nenhuma disputa ao vivo agora.</p>
              <p className="text-sm text-muted">A próxima vitrine abre em breve, confira a agenda abaixo.</p>
            </div>
            <Link href="/vencedores" className="btn-secondary text-sm">
              Ver quem já venceu
            </Link>
          </div>
        )}
      </section>

      {/* Arrematados */}
      {winners.length > 0 && (
        <section className="space-y-5">
          <SectionHead
            title="Arrematados"
            sub="Produtos que já saíram nas disputas, pelo valor final do arremate."
            link={{ href: "/vencedores", label: "Mural de vencedores" }}
          />
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {winners.slice(0, 8).map((w) => (
              <WonTile key={w.id} auction={w} />
            ))}
          </div>
        </section>
      )}

      {/* Como funciona: 4 passos + simulação */}
      <section className="space-y-6">
        <SectionHead title="Como funciona" link={{ href: "/bem-vindo", label: "Entender em detalhes" }} />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <ol className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-px rounded-2xl overflow-hidden border border-line bg-line">
            {[
              { icon: UserPlus, title: "Crie sua conta", desc: "Cadastro gratuito com CPF. Uma conta por pessoa." },
              {
                icon: QrCode,
                title: "Recarregue via PIX",
                desc: `${minPackageCents ? `Pacotes a partir de ${formatBrlFromCents(minPackageCents)}. ` : ""}A primeira recarga valida sua conta.`,
              },
              { icon: Gavel, title: "Dê seus lances", desc: "Cada lance sobe R$ 0,01 e reinicia o relógio." },
              { icon: Trophy, title: "O último lance leva", desc: "Zerou o relógio, quem está na frente paga o arremate e recebe em casa." },
            ].map((step, i) => (
              <li key={step.title} className="bg-surface p-6">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-sm font-extrabold text-royal">0{i + 1}</span>
                  <step.icon className="w-5 h-5 text-muted" />
                </div>
                <h3 className="font-display font-bold text-ink text-lg mt-2">{step.title}</h3>
                <p className="text-sm text-muted mt-1 leading-relaxed">{step.desc}</p>
              </li>
            ))}
          </ol>
          <div className="lg:col-span-6 space-y-2">
            <p className="text-xs font-bold uppercase tracking-widest text-muted">Teste agora, sem gastar nada</p>
            <InteractiveSimulator />
          </div>
        </div>
      </section>

      {/* Quem arrematou, recebeu */}
      {withVideo.length > 0 && (
        <section className="space-y-5">
          <SectionHead
            title="Quem arrematou, recebeu"
            sub="Arremates reais, com o vídeo do envio para você conferir."
            link={{ href: "/vencedores", label: "Ver todos" }}
          />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {withVideo.map((w) => (
              <DeliveredCard key={w.id} auction={w} />
            ))}
          </div>
        </section>
      )}

      {/* Próximas vitrines */}
      {calendar.length > 0 && <UpcomingCarousel products={calendar} />}

      {/* Diferenciais */}
      <section className="space-y-6">
        <SectionHead title="Por que disputar aqui" sub="Regras claras, produtos novos e entrega comprovada." />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {DIFFERENTIALS.map((d) => (
            <div key={d.title} className="card p-6">
              <span className="h-10 w-10 rounded-xl bg-royal-50 text-royal flex items-center justify-center">
                <d.icon className="w-5 h-5" />
              </span>
              <h3 className="font-display font-bold text-ink mt-4">{d.title}</h3>
              <p className="text-sm text-muted mt-1 leading-relaxed">{d.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Números da plataforma */}
      {showStats && stats && (
        <section className="rounded-3xl bg-midnight text-white p-8 sm:p-10">
          <p className="text-xs font-bold uppercase tracking-widest text-white/60">Em números</p>
          <dl className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              { label: "clientes cadastrados", value: stats.registered.toLocaleString("pt-BR") },
              { label: "produtos arrematados", value: stats.auctionsWon.toLocaleString("pt-BR") },
              { label: "envios comprovados", value: stats.delivered.toLocaleString("pt-BR") },
              {
                label: "de economia para quem arrematou",
                value: formatBrlFromCents(stats.savedCents).replace(/,\d{2}$/, ""),
              },
            ].map((m) => (
              <div key={m.label}>
                <dd className="font-mono font-extrabold text-3xl sm:text-4xl tabular-nums">{m.value}</dd>
                <dt className="text-xs sm:text-sm text-white/65 mt-1">{m.label}</dt>
              </div>
            ))}
          </dl>
          <p className="text-[11px] text-white/45 mt-6">
            Economia = valor de loja menos o valor final do arremate (lances usados não incluídos).
          </p>
        </section>
      )}

      {/* Depoimentos */}
      {reviews.length > 0 && (
        <section className="space-y-5">
          <SectionHead title="Quem recebeu, conta" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {reviews.slice(0, 3).map((r) => (
              <figure key={r.id} className="card p-6 flex flex-col gap-4">
                <Quote className="w-6 h-6 text-royal/40" />
                <blockquote className="text-sm text-ink leading-relaxed flex-1">{r.comment}</blockquote>
                <figcaption className="flex items-center justify-between gap-3 border-t border-line pt-4">
                  <span className="text-xs">
                    <span className="block font-semibold text-ink">
                      {r.userName}
                      {r.userPlace ? ` · ${r.userPlace}` : ""}
                    </span>
                    <span className="text-muted">{r.productName}</span>
                  </span>
                  <span className="flex gap-0.5" aria-label={`${r.rating} de 5 estrelas`}>
                    {Array.from({ length: 5 }, (_, i) => (
                      <Star key={i} className={`w-3.5 h-3.5 ${i < r.rating ? "fill-amber-400 text-amber-400" : "text-line"}`} />
                    ))}
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {/* Chamada final */}
      <section className="card p-8 sm:p-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <h2 className="font-display font-bold text-2xl sm:text-3xl text-ink">Seu próximo arremate começa com um lance.</h2>
          <p className="text-sm text-muted mt-2 max-w-xl">
            Produtos novos, regras claras e entrega comprovada. Recarregue e entre na próxima disputa.
          </p>
        </div>
        <div className="flex flex-wrap gap-3 shrink-0">
          <Link href="/fichas" className="btn-primary !py-3 !px-6">
            Recarregar lances
          </Link>
          <Link href="/leiloes" className="btn-secondary !py-3 !px-6">
            Ver disputas
          </Link>
        </div>
      </section>

      {/* Dúvidas */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-4">
          <h2 className="font-display font-bold text-2xl sm:text-3xl text-ink">Dúvidas frequentes</h2>
          <p className="text-sm text-muted mt-2">
            Não achou o que procurava? Fale com o suporte pelo botão de ajuda.
          </p>
        </div>
        <div className="lg:col-span-8 divide-y divide-line border-y border-line">
          {faqs.map((faq) => (
            <details key={faq.q} className="group py-4">
              <summary className="font-display font-semibold text-ink cursor-pointer list-none flex items-center justify-between gap-4">
                <span>{faq.q}</span>
                <ChevronDown className="w-4 h-4 text-muted shrink-0 transition group-open:rotate-180" />
              </summary>
              <p className="text-sm text-muted mt-2 leading-relaxed">{faq.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

function SectionHead({
  title,
  sub,
  hint,
  link,
}: {
  title: string;
  sub?: string;
  hint?: string;
  link?: { href: string; label: string };
}) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div>
      <h2 className="font-display font-bold text-2xl sm:text-3xl text-ink flex items-center gap-3">
        {title}
        {hint && (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-danger-50 text-danger px-2 py-0.5 text-xs font-bold">
            <span className="h-1.5 w-1.5 rounded-full bg-danger animate-pulse" />
            {hint}
          </span>
        )}
      </h2>
      {sub && <p className="text-sm text-muted mt-1">{sub}</p>}
      </div>
      {link && (
        <Link href={link.href} className="text-sm font-semibold text-royal hover:underline inline-flex items-center gap-1 shrink-0">
          {link.label}
          <ArrowRight className="w-4 h-4" />
        </Link>
      )}
    </div>
  );
}

/** Vitrine em destaque quando há disputa ao vivo: produto, relógio e lance rápido. */
function SpotlightLive({
  auction,
  clockOffsetMs,
  bidding,
  isLeading,
  onBid,
}: {
  auction: AuctionDto;
  clockOffsetMs: number;
  bidding: boolean;
  isLeading: boolean;
  onBid: (id: string) => void;
}) {
  const ms = useRemainingMs(auction.endsAt, true, clockOffsetMs);
  const secs = Math.ceil(ms / 1000);
  const pct = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  return (
    <div className="card overflow-hidden flex flex-col">
      <div className="flex items-center justify-between px-5 pt-4">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-danger text-white px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider">
          <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" /> Em destaque agora
        </span>
        <span className={`inline-flex items-center gap-1 font-mono font-extrabold text-lg tabular-nums ${secs <= 5 ? "text-danger" : "text-ink"}`}>
          <Timer className="w-4 h-4" />
          {String(secs).padStart(2, "0")}s
        </span>
      </div>
      <Link href={`/leilao/${auction.id}`} className="block aspect-[16/10] p-6">
        <img src={auction.product.images[0] || "/products/iphone-17-pro-max.svg"} alt={auction.product.name} className="w-full h-full object-contain" />
      </Link>
      <div className="px-5 pb-5 space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display font-bold text-ink truncate">{auction.product.name}</p>
            <p className="text-xs text-muted flex items-center gap-1.5 mt-0.5">
              <span className="h-5 w-5 rounded-full bg-midnight text-white text-[9px] font-bold flex items-center justify-center">
                {initialsOf(auction.lastBidderName)}
              </span>
              {auction.lastBidderName ? `${auction.lastBidderName}${auction.lastBidderPlace ? ` · ${auction.lastBidderPlace}` : ""}` : "Sem lances ainda"}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p key={auction.priceCents} className="price-pop text-2xl text-royal">{formatBrlFromCents(auction.priceCents)}</p>
            {pct > 0 && <p className="text-[11px] font-bold text-success">-{pct}% da loja</p>}
          </div>
        </div>
        <button
          type="button"
          disabled={bidding || isLeading}
          onClick={() => onBid(auction.id)}
          className={isLeading ? "w-full rounded-xl bg-success-50 text-success border border-success/35 py-3 font-extrabold text-sm" : "btn-primary w-full"}
        >
          {bidding ? <Loader2 className="w-4 h-4 animate-spin" /> : isLeading ? "Você está na frente!" : (<><Gavel className="w-4 h-4" /> Dar lance rápido</>)}
        </button>
      </div>
    </div>
  );
}

/** Sem disputa ao vivo: destaca o último arremate, com o vídeo real do envio. */
function SpotlightWon({ auction }: { auction: AuctionDto }) {
  const pct = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  return (
    <div className="card overflow-hidden flex flex-col">
      <div className="px-5 pt-4">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-midnight text-white px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider">
          <BadgeCheck className="w-3.5 h-3.5" /> Último arremate
        </span>
      </div>
      <Link href={`/leilao/${auction.id}`} className="block aspect-[16/10] p-6">
        <img src={auction.product.images[0] || "/products/iphone-17-pro-max.svg"} alt={auction.product.name} className="w-full h-full object-contain" />
      </Link>
      <div className="px-5 pb-5 space-y-3">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="font-display font-bold text-ink truncate">{auction.product.name}</p>
            <p className="text-xs text-muted">
              {auction.winnerName}
              {auction.winnerPlace ? ` · ${auction.winnerPlace}` : ""}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-mono font-extrabold text-2xl text-success">{formatBrlFromCents(auction.priceCents)}</p>
            <p className="text-[11px] text-muted">
              <span className="line-through">{formatBrlFromCents(auction.product.retailPriceCents)}</span>
              {pct > 0 && <strong className="ml-1 text-success">-{pct}%</strong>}
            </p>
          </div>
        </div>
        {auction.proofVideoUrl ? (
          <ProofVideoButton url={auction.proofVideoUrl} title={`Envio: ${auction.product.name}`} className="w-full justify-center" />
        ) : (
          <Link href="/vencedores" className="btn-secondary w-full text-sm">
            Ver todos os vencedores
          </Link>
        )}
      </div>
    </div>
  );
}

function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

/** Cartão compacto de um produto arrematado. */
function WonTile({ auction }: { auction: AuctionDto }) {
  const pct = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  return (
    <Link href={`/leilao/${auction.id}`} className="group card card-hover overflow-hidden flex flex-col">
      <div className="relative aspect-square bg-ice p-5">
        <img
          src={auction.product.images[0] || "/products/iphone-17-pro-max.svg"}
          alt={auction.product.name}
          className="w-full h-full object-contain transition-transform duration-300 group-hover:scale-[1.04]"
        />
        {pct > 0 && (
          <span className="absolute top-3 right-3 rounded-lg bg-success text-white px-2 py-0.5 text-[10px] font-extrabold">
            -{pct}%
          </span>
        )}
      </div>
      <div className="p-3.5 flex-1 flex flex-col">
        <p className="font-display font-bold text-ink text-sm line-clamp-2 min-h-[2.5rem]">{auction.product.name}</p>
        <p className="text-[11px] text-muted mt-1 truncate">
          {auction.winnerName || "—"}
          {auction.winnerPlace ? ` · ${auction.winnerPlace}` : ""}
        </p>
        <div className="mt-2 flex items-baseline justify-between gap-2">
          <span className="font-mono font-extrabold text-success">{formatBrlFromCents(auction.priceCents)}</span>
          <span className="text-[11px] text-muted line-through">{formatBrlFromCents(auction.product.retailPriceCents)}</span>
        </div>
      </div>
    </Link>
  );
}

/** Arremate com envio gravado: produto, quem recebeu e o vídeo. */
function DeliveredCard({ auction }: { auction: AuctionDto }) {
  const pct = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  const day = formatDay(auction.finishedAt);
  return (
    <article className="card overflow-hidden flex flex-col">
      <div className="flex items-center justify-between px-5 pt-4">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-success-50 text-success px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider">
          <BadgeCheck className="w-3.5 h-3.5" /> Envio confirmado
        </span>
        {pct > 0 && <span className="text-xs font-extrabold text-success">-{pct}%</span>}
      </div>
      <div className="aspect-[16/10] p-6">
        <img
          src={auction.product.images[0] || "/products/iphone-17-pro-max.svg"}
          alt={auction.product.name}
          className="w-full h-full object-contain"
        />
      </div>
      <div className="px-5 pb-5 space-y-3 mt-auto">
        <div>
          <p className="font-display font-bold text-ink truncate">{auction.product.name}</p>
          <p className="text-xs text-muted flex items-center gap-1.5 mt-1">
            <span className="h-5 w-5 rounded-full bg-midnight text-white text-[9px] font-bold flex items-center justify-center">
              {initialsOf(auction.winnerName)}
            </span>
            {auction.winnerName}
            {auction.winnerPlace ? ` · ${auction.winnerPlace}` : ""}
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-2 rounded-xl bg-ice p-3 text-center">
          <div>
            <dt className="text-[10px] text-muted">Arremate</dt>
            <dd className="font-mono font-extrabold text-sm text-success">{formatBrlFromCents(auction.priceCents)}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-muted">Na loja</dt>
            <dd className="font-mono text-sm text-ink line-through">{formatBrlFromCents(auction.product.retailPriceCents)}</dd>
          </div>
          <div>
            <dt className="text-[10px] text-muted">Data</dt>
            <dd className="font-mono text-sm text-ink">{day || "—"}</dd>
          </div>
        </dl>
        <ProofVideoButton
          url={auction.proofVideoUrl!}
          title={`Envio: ${auction.product.name}`}
          className="w-full justify-center"
        />
      </div>
    </article>
  );
}

/** Carrossel das próximas vitrines: sem barra de rolagem, com setas e encaixe por cartão. */
function UpcomingCarousel({ products }: { products: ProductDto[] }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const updateEdges = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setEdges({
      start: el.scrollLeft <= 4,
      end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4,
    });
  }, []);

  useEffect(() => {
    updateEdges();
    window.addEventListener("resize", updateEdges);
    return () => window.removeEventListener("resize", updateEdges);
  }, [updateEdges, products.length]);

  const page = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (!el) return;
    const card = el.querySelector<HTMLElement>("[data-card]");
    const step = card ? card.offsetWidth + 16 : 240;
    // Avança quantos cartões couberem inteiros na tela.
    const perView = Math.max(1, Math.floor(el.clientWidth / step));
    el.scrollBy({ left: dir * step * perView, behavior: "smooth" });
  };

  const fade =
    edges.start && edges.end
      ? undefined
      : `linear-gradient(to right, ${edges.start ? "#000" : "transparent"} 0, #000 48px, #000 calc(100% - 48px), ${
          edges.end ? "#000" : "transparent"
        } 100%)`;

  return (
    <section className="space-y-5">
      <div className="flex items-end justify-between gap-4">
        <h2 className="font-display font-bold text-2xl sm:text-3xl text-ink">Próximas vitrines</h2>
        {!(edges.start && edges.end) && (
          <div className="flex gap-2">
            {([-1, 1] as const).map((dir) => {
              const disabled = dir === -1 ? edges.start : edges.end;
              const Icon = dir === -1 ? ChevronLeft : ChevronRight;
              return (
                <button
                  key={dir}
                  type="button"
                  onClick={() => page(dir)}
                  disabled={disabled}
                  aria-label={dir === -1 ? "Anteriores" : "Próximas"}
                  className="h-10 w-10 rounded-xl border border-line bg-surface flex items-center justify-center text-ink transition hover:border-royal hover:text-royal disabled:opacity-35 disabled:hover:border-line disabled:hover:text-ink cursor-pointer disabled:cursor-default"
                >
                  <Icon className="w-5 h-5" />
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div
        ref={trackRef}
        onScroll={updateEdges}
        className="no-scrollbar flex gap-4 overflow-x-auto snap-x snap-mandatory scroll-smooth"
        style={fade ? { maskImage: fade, WebkitMaskImage: fade } : undefined}
      >
        {products.map((product) => (
          <article
            key={product.id}
            data-card
            className="group card card-hover w-[calc(50%-0.5rem)] sm:w-56 shrink-0 snap-start overflow-hidden"
          >
            <div className="relative aspect-square bg-ice p-5 flex items-center justify-center">
              <img
                src={product.images[0] || "/products/iphone-17-pro-max.svg"}
                alt={product.name}
                className="w-full h-full object-contain transition-transform duration-300 group-hover:scale-[1.04]"
              />
              <span className="absolute top-3 left-3 inline-flex items-center gap-1 rounded-lg bg-surface/90 border border-line px-2 py-0.5 text-[10px] font-bold text-ink">
                <CalendarClock className="w-3 h-3 text-royal" />
                Em breve
              </span>
            </div>
            <div className="p-3.5">
              <p className="font-display font-bold text-ink text-sm line-clamp-2 min-h-[2.5rem]">{product.name}</p>
              <p className="mt-1 text-[11px] text-muted">
                Na loja <span className="font-semibold text-ink">{formatBrlFromCents(product.retailPriceCents)}</span>
              </p>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

/** Destaque do Hero quando não há disputa ao vivo nem vencedor recente, mas existe catálogo. */
function SpotlightUpcoming({ product }: { product: ProductDto }) {
  return (
    <div className="card p-5 flex-1 flex flex-col justify-between gap-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-royal-50 text-royal px-2.5 py-1 text-[11px] font-extrabold uppercase tracking-wider">
          <CalendarClock className="w-3.5 h-3.5" />
          Próxima vitrine
        </span>
        <span className="text-[11px] font-semibold text-muted">Em breve</span>
      </div>

      <div className="flex-1 min-h-[12rem] rounded-2xl bg-ice p-5 flex items-center justify-center">
        <img
          src={product.images[0] || "/products/iphone-17-pro-max.svg"}
          alt={product.name}
          className="max-h-44 w-full object-contain drop-shadow-lg"
        />
      </div>

      <div className="space-y-3">
        <div>
          <p className="font-display font-bold text-lg text-ink line-clamp-1">{product.name}</p>
          <p className="text-xs text-muted mt-0.5">
            Valor de loja:{" "}
            <strong className="font-mono text-ink">
              {formatBrlFromCents(product.retailPriceCents)}
            </strong>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Link href="/fichas" className="btn-primary !py-2.5 text-xs justify-center">
            Garantir lances
          </Link>
          <Link href="/leiloes" className="btn-secondary !py-2.5 text-xs justify-center">
            Ver agenda
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Destaque elegante quando ainda não há disputas nem produtos no catálogo. */
function SpotlightPlaceholder() {
  return (
    <div className="card p-6 flex-1 flex flex-col justify-between gap-5">
      <span className="inline-flex items-center gap-1.5 self-start rounded-lg bg-royal-50 text-royal px-2.5 py-1 text-[11px] font-extrabold uppercase tracking-wider">
        <Timer className="w-3.5 h-3.5" />
        Como funciona
      </span>
      <div className="space-y-3">
        <h2 className="font-display font-bold text-2xl text-ink leading-tight">
          Disputas transparentes, do primeiro lance ao envio.
        </h2>
        <ul className="space-y-2 text-xs text-muted">
          <li className="flex items-center gap-2">
            <UserPlus className="w-4 h-4 text-royal shrink-0" />
            Cadastro rápido com 1 conta por CPF
          </li>
          <li className="flex items-center gap-2">
            <QrCode className="w-4 h-4 text-royal shrink-0" />
            Recarga instantânea via PIX
          </li>
          <li className="flex items-center gap-2">
            <Trophy className="w-4 h-4 text-royal shrink-0" />
            Último lance leva o produto novo com NF
          </li>
        </ul>
      </div>
      <Link href="/fichas" className="btn-primary !py-2.5 text-xs justify-center">
        Ver pacotes de lances
        <ArrowRight className="w-4 h-4" />
      </Link>
    </div>
  );
}
