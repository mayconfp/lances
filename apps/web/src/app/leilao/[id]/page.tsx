"use client";

import {
  discountPercent,
  formatBrlFromCents,
  type AuctionDto,
  type AutobidDto,
  type BidDto,
  type NextAuctionSummaryDto,
  type PaymentDto,
  type WsAuctionMessage,
  type WsPresenceMessage,
} from "@lances/shared";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  CalendarClock,
  CheckCircle2,
  Crown,
  Eye,
  Flame,
  Gavel,
  Loader2,
  PackageCheck,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatSchedule, initialsOf } from "@/components/AuctionCard";
import { AuctionTimer } from "@/components/AuctionTimer";
import { PixPaymentModal } from "@/components/PixPaymentModal";
import { WinChoiceCard } from "@/components/WinChoiceCard";
import { useAuctionWs } from "@/hooks/use-auction-ws";
import { ApiError, apiFetch } from "@/lib/api";
import {
  playBidTick,
  playLeadChime,
  playOutbidAlert,
  playWinFanfare,
  unlockAudio,
} from "@/lib/auction-sound";
import { useAuth } from "@/lib/auth-context";

/** Quantos lances recentes a página mostra (nome curto + UF). */
const HISTORY_SIZE = 3;
const MIN_VIEWERS_TO_SHOW = 10;
const SOUND_STORAGE_KEY = "lancepro_room_sound";

export default function AuctionDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const auctionId = String(params.id);
  const { user, updateTokens, refreshUser } = useAuth();

  const [auction, setAuction] = useState<AuctionDto | null>(null);
  const [history, setHistory] = useState<BidDto[]>([]);
  const [autobid, setAutobid] = useState<AutobidDto | null>(null);
  const [autobidQty, setAutobidQty] = useState(25);
  const [imageIdx, setImageIdx] = useState(0);
  const [iWon, setIWon] = useState(false);
  const [winPayment, setWinPayment] = useState<PaymentDto | null>(null);
  const [modalPayment, setModalPayment] = useState<PaymentDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [bidding, setBidding] = useState(false);
  const [savingAutobid, setSavingAutobid] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "error";
    msg: string;
  } | null>(null);
  const [viewersCount, setViewersCount] = useState(1);
  const [participantsCount, setParticipantsCount] = useState(0);
  const [recentBidsPerMin, setRecentBidsPerMin] = useState(0);
  const [nextAuction, setNextAuction] = useState<NextAuctionSummaryDto | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [outbidAlert, setOutbidAlert] = useState<{
    byName: string;
    byPlace: string;
    priceCents: number;
    at: number;
  } | null>(null);

  const wasLeadingRef = useRef(false);
  const wasWonRef = useRef(false);
  const seenBiddersRef = useRef<Set<string>>(new Set());
  const recentBidTimesRef = useRef<number[]>([]);
  const soundEnabledRef = useRef(true);
  const autobidCardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SOUND_STORAGE_KEY);
      if (saved === "0") {
        setSoundEnabled(false);
        soundEnabledRef.current = false;
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const toggleSound = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      if (next) unlockAudio();
      try {
        window.localStorage.setItem(SOUND_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    const id = setInterval(() => {
      const cutoff = Date.now() - 60_000;
      const pruned = recentBidTimesRef.current.filter((t) => t >= cutoff);
      recentBidTimesRef.current = pruned;
      setRecentBidsPerMin(pruned.length);
    }, 5_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!outbidAlert) return;
    const id = setTimeout(() => setOutbidAlert(null), 10_000);
    return () => clearTimeout(id);
  }, [outbidAlert]);

  const loadDetail = useCallback(async () => {
    try {
      const res = await apiFetch<{
        auction: AuctionDto;
        history: BidDto[];
        myAutobid: AutobidDto | null;
        iWon: boolean;
        winPayment: PaymentDto | null;
        viewersCount?: number;
        participantsCount?: number;
        recentBidsCount?: number;
        nextAuction?: NextAuctionSummaryDto | null;
      }>(`/api/auctions/${auctionId}`);
      setAuction(res.auction);
      setHistory(res.history);
      setAutobid(res.myAutobid);
      if (res.myAutobid) setAutobidQty(res.myAutobid.maxBids);
      setIWon(res.iWon);
      if (res.iWon && !wasWonRef.current && soundEnabledRef.current) {
        playWinFanfare();
      }
      wasWonRef.current = res.iWon;
      setWinPayment(res.winPayment);
      if (typeof res.viewersCount === "number") {
        setViewersCount(Math.max(1, res.viewersCount));
      }
      if (typeof res.participantsCount === "number") {
        setParticipantsCount(res.participantsCount);
      }
      for (const b of res.history) {
        seenBiddersRef.current.add(b.username);
      }
      if (typeof res.recentBidsCount === "number" && res.recentBidsCount > 0) {
        const now = Date.now();
        recentBidTimesRef.current = Array.from(
          { length: res.recentBidsCount },
          (_, idx) => now - Math.min(30_000, idx * 2_000)
        );
        setRecentBidsPerMin(res.recentBidsCount);
      }
      setNextAuction(res.nextAuction ?? null);
    } catch (err) {
      setFeedback({
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao carregar disputa",
      });
    } finally {
      setLoading(false);
    }
  }, [auctionId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const handlePresence = useCallback(
    (msg: WsPresenceMessage) => {
      if (msg.auctionId !== auctionId) return;
      setViewersCount(Math.max(1, msg.viewersCount));
    },
    [auctionId]
  );

  const handleWsMessage = useCallback(
    (msg: WsAuctionMessage) => {
      if (msg.auction.id !== auctionId) return;
      setAuction(msg.auction);
      if (typeof msg.viewersCount === "number") {
        setViewersCount(Math.max(1, msg.viewersCount));
      }
      if (msg.bid) {
        const bid = msg.bid;
        setHistory((prev) =>
          prev.some((b) => b.id === bid.id)
            ? prev
            : [bid, ...prev].slice(0, HISTORY_SIZE)
        );

        const now = Date.now();
        const cutoff = now - 60_000;
        const pruned = recentBidTimesRef.current.filter((t) => t >= cutoff);
        pruned.push(now);
        recentBidTimesRef.current = pruned;
        setRecentBidsPerMin(pruned.length);

        if (!seenBiddersRef.current.has(bid.username)) {
          seenBiddersRef.current.add(bid.username);
          setParticipantsCount((prev) => prev + 1);
        }

        if (user) {
          if (bid.username === user.bidderKey) {
            setOutbidAlert(null);
            wasLeadingRef.current = true;
          } else if (wasLeadingRef.current) {
            setOutbidAlert({
              byName: bid.name,
              byPlace: bid.place,
              priceCents: bid.priceCents,
              at: now,
            });
            if (soundEnabledRef.current) {
              playOutbidAlert();
            }
            wasLeadingRef.current = false;
          }
        }
      }
      if (msg.auction.status !== "live") {
        loadDetail();
      } else if (msg.bid && msg.bid.username === user?.bidderKey) {
        // Lance meu (inclusive do lance automático): atualiza saldo e painel.
        loadDetail();
        refreshUser();
      }
    },
    [auctionId, loadDetail, user, refreshUser]
  );

  const { connected, clockOffsetMs } = useAuctionWs({
    sub: [auctionId],
    onMessage: handleWsMessage,
    onPresence: handlePresence,
    onReconnect: loadDetail,
  });

  useEffect(() => {
    if (!user || !auction) return;
    wasLeadingRef.current = auction.lastBidderId === user.bidderKey;
  }, [user, auction]);

  const handleBid = async () => {
    if (!user) {
      router.push(`/entrar?next=/leilao/${auctionId}`);
      return;
    }
    unlockAudio();
    setBidding(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        auction: AuctionDto;
        bid: BidDto;
        tokens: typeof user.tokens;
      }>(`/api/auctions/${auctionId}/bid`, {
        method: "POST",
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      setAuction(res.auction);
      setHistory((prev) =>
        prev.some((b) => b.id === res.bid.id)
          ? prev
          : [res.bid, ...prev].slice(0, HISTORY_SIZE)
      );
      if (!seenBiddersRef.current.has(res.bid.username)) {
        seenBiddersRef.current.add(res.bid.username);
        setParticipantsCount((prev) => prev + 1);
      }
      updateTokens(res.tokens);
      setOutbidAlert(null);
      wasLeadingRef.current = true;
      if (soundEnabledRef.current) {
        playLeadChime();
      }
      setFeedback({ type: "ok", msg: "Lance registrado! Você está na frente." });
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        router.push("/fichas");
        return;
      }
      setFeedback({
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao enviar lance",
      });
    } finally {
      setBidding(false);
    }
  };

  const handleSaveAutobid = async () => {
    setSavingAutobid(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ autobid: AutobidDto }>(
        `/api/auctions/${auctionId}/autobid`,
        {
          method: "PUT",
          body: JSON.stringify({ maxBids: autobidQty }),
        }
      );
      setAutobid(res.autobid);
      setFeedback({
        type: "ok",
        msg: `Lance automático ativado com até ${res.autobid.maxBids} lances.`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao configurar auto-bid",
      });
    } finally {
      setSavingAutobid(false);
    }
  };

  const handleStopAutobid = async () => {
    setSavingAutobid(true);
    try {
      await apiFetch(`/api/auctions/${auctionId}/autobid`, { method: "DELETE" });
      setAutobid((prev) => (prev ? { ...prev, active: false } : null));
      setFeedback({ type: "ok", msg: "Lance automático pausado." });
    } finally {
      setSavingAutobid(false);
    }
  };

  if (loading) {
    return (
      <div className="py-12 grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card h-96 animate-pulse" />
        <div className="card h-96 animate-pulse" />
      </div>
    );
  }

  if (!auction) {
    return (
      <div className="py-16 text-center card mt-8">
        <p className="font-display font-bold text-xl text-ink">
          Disputa não encontrada
        </p>
        <Link href="/leiloes" className="btn-primary mt-4">
          Voltar às disputas
        </Link>
      </div>
    );
  }

  const pctOff = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  const savedCents = Math.max(0, auction.product.retailPriceCents - auction.priceCents);
  const isLeading = Boolean(user && auction.lastBidderId === user.bidderKey);
  const needsPixVerify = Boolean(user && !user.pixVerified && !user.allowCourtesy);
  const images = auction.product.images.length > 0 ? auction.product.images : ["/products/iphone-17-pro-max.svg"];
  const mainImage = images[Math.min(imageIdx, images.length - 1)]!;
  const live = auction.status === "live";
  const finished = auction.status === "finished";
  const leaderName = finished ? auction.winnerName : auction.lastBidderName;
  const leaderPlace = finished ? auction.winnerPlace : auction.lastBidderPlace;

  return (
    <div className="py-2 space-y-6 animate-reveal">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/leiloes"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-ink transition"
        >
          <ArrowLeft className="w-4 h-4" />
          Disputas
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {live && recentBidsPerMin >= 4 && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold border ${
                recentBidsPerMin >= 8
                  ? "bg-danger-50 text-danger border-danger/30 animate-pulse"
                  : "bg-warning-50 text-amber-700 border-warning/35"
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              {recentBidsPerMin >= 8 ? "Ritmo intenso" : "Disputa aquecida"}
            </span>
          )}
          {live && participantsCount > 0 && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-surface border border-line px-2.5 py-1 text-xs font-semibold text-ink"
              title="Contas que já deram lance nesta disputa"
            >
              <Users className="w-3.5 h-3.5 text-royal" />
              <strong className="tabular-nums">{participantsCount}</strong>
              <span className="text-muted hidden sm:inline">
                {participantsCount === 1 ? "participante" : "participantes"}
              </span>
            </span>
          )}
          {live && viewersCount >= MIN_VIEWERS_TO_SHOW && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-surface border border-line px-2.5 py-1 text-xs font-semibold text-ink"
              title="Pessoas e contas acompanhando esta disputa ao vivo agora"
            >
              <Eye className="w-3.5 h-3.5 text-royal" />
              <strong className="tabular-nums">{viewersCount}</strong>
              <span className="text-muted hidden sm:inline">assistindo</span>
            </span>
          )}
          <button
            type="button"
            onClick={toggleSound}
            className="inline-flex items-center gap-1 rounded-full bg-surface border border-line px-2.5 py-1 text-xs font-semibold text-ink hover:border-royal transition cursor-pointer"
            title={soundEnabled ? "Silenciar alertas da sala" : "Ativar alertas sonoros da sala"}
            aria-label={soundEnabled ? "Silenciar alertas da sala" : "Ativar alertas sonoros da sala"}
          >
            {soundEnabled ? (
              <>
                <Volume2 className="w-3.5 h-3.5 text-royal" />
                <span className="hidden sm:inline">Som</span>
              </>
            ) : (
              <>
                <VolumeX className="w-3.5 h-3.5 text-muted" />
                <span className="hidden sm:inline text-muted">Mudo</span>
              </>
            )}
          </button>
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ${
              connected ? "text-success" : "bg-warning-50 text-warning"
            }`}
          >
            {connected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {connected ? "Ao vivo" : "Reconectando…"}
          </span>
        </div>
      </div>

      {needsPixVerify && (
        <div className="rounded-2xl bg-warning-50 border border-warning/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-warning font-semibold">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Para proteger as disputas contra contas duplicadas, faça sua primeira recarga PIX para
              validar seu CPF antes de dar lances.
            </span>
          </div>
          <Link href="/fichas" className="btn-primary text-xs !py-2 shrink-0">
            Ativar com PIX
          </Link>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Galeria + produto */}
        <div className="lg:col-span-7 space-y-5">
          <div className="card overflow-hidden">
            <div className="relative aspect-[4/3] bg-ice flex items-center justify-center p-8">
              <img src={mainImage} alt={auction.product.name} className="w-full h-full object-contain" />
              {pctOff > 0 && (
                <span className="absolute top-4 left-4 rounded-lg bg-success px-2.5 py-1 font-mono text-xs font-extrabold text-white">
                  -{pctOff}% da loja
                </span>
              )}
            </div>
            {images.length > 1 && (
              <div className="flex gap-2 p-3 border-t border-line overflow-x-auto">
                {images.map((src, i) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setImageIdx(i)}
                    className={`h-16 w-16 shrink-0 rounded-xl border-2 bg-ice p-1.5 transition cursor-pointer ${
                      i === imageIdx ? "border-royal" : "border-transparent hover:border-line"
                    }`}
                    aria-label={`Foto ${i + 1}`}
                  >
                    <img src={src} alt="" className="w-full h-full object-contain" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <h1 className="font-display font-bold text-2xl sm:text-3xl text-ink">{auction.product.name}</h1>
            <p className="text-sm text-muted leading-relaxed whitespace-pre-line">{auction.product.description}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {[
                { icon: PackageCheck, label: "Novo e lacrado" },
                { icon: ShieldCheck, label: "Nota fiscal e garantia" },
                { icon: QrCode, label: "Pagamento via PIX" },
              ].map((t) => (
                <span key={t.label} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-ink">
                  <t.icon className="w-3.5 h-3.5 text-royal" />
                  {t.label}
                </span>
              ))}
            </div>
          </div>

          {finished && auction.proofVideoUrl && (
            <div className="card p-5 grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 items-center">
              <div>
                <p className="font-display font-bold text-ink flex items-center gap-2">
                  <PackageCheck className="w-5 h-5 text-success" />
                  Comprovante de envio
                </p>
                <p className="text-xs text-muted mt-1">
                  Vídeo real do produto sendo preparado e enviado para {auction.winnerName || "o arrematante"}
                  {auction.winnerPlace ? ` (${auction.winnerPlace})` : ""}.
                </p>
              </div>
              <video
                src={auction.proofVideoUrl}
                controls
                playsInline
                preload="metadata"
                className="w-full sm:w-48 aspect-[9/16] rounded-xl bg-black object-contain"
              />
            </div>
          )}
        </div>

        {/* Painel de pregão */}
        <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-24">
          <div className="card overflow-hidden">
            <div className="bg-midnight text-white px-5 py-4 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider">
                {live ? (
                  <>
                    <span className="h-2 w-2 rounded-full bg-danger animate-pulse" /> Pregão aberto
                  </>
                ) : finished ? (
                  <>
                    <Trophy className="w-4 h-4 text-cyan" /> Arrematado
                  </>
                ) : (
                  <>
                    <CalendarClock className="w-4 h-4" />
                    {auction.timeTbd ? "Próxima vitrine" : formatSchedule(auction.scheduledFor || auction.startsAt)}
                  </>
                )}
              </span>
              <span className="text-xs text-white/70 font-mono">{auction.bidCount} lances</span>
            </div>

            <div className="p-5 space-y-5">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs text-muted">{finished ? "Valor final" : "Valor atual"}</p>
                  <p
                    key={auction.priceCents}
                    className={`price-pop text-5xl ${finished ? "text-success" : "text-ink"}`}
                  >
                    {formatBrlFromCents(auction.priceCents)}
                  </p>
                  <p className="text-xs text-muted mt-1">
                    Loja <span className="line-through">{formatBrlFromCents(auction.product.retailPriceCents)}</span>
                    {savedCents > 0 && (
                      <strong className="ml-1.5 text-success">economia de {formatBrlFromCents(savedCents)}</strong>
                    )}
                  </p>
                </div>
                {live && (
                  <AuctionTimer
                    endsAt={auction.endsAt}
                    status={auction.status}
                    clockOffsetMs={clockOffsetMs}
                    timerSeconds={auction.timerSeconds}
                    size="sm"
                    onCriticalTick={(sec) => {
                      if (soundEnabledRef.current && live) {
                        playBidTick(sec);
                      }
                    }}
                  />
                )}
              </div>

              {live && isLeading ? (
                <div className="flex items-center gap-3 rounded-2xl bg-success-50 border-2 border-success/45 px-3.5 py-3 shadow-sm transition-all">
                  <span className="h-10 w-10 shrink-0 rounded-full bg-success text-white flex items-center justify-center shadow-sm">
                    <Crown className="w-5 h-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-extrabold text-success leading-tight">
                      Você está liderando!
                    </p>
                    <p className="text-[11px] font-semibold text-ink/80 mt-0.5">
                      {viewersCount >= MIN_VIEWERS_TO_SHOW
                        ? `${viewersCount} assistindo agora${participantsCount > 0 ? ` · ${participantsCount} na disputa` : ""}`
                        : participantsCount > 1
                          ? `${participantsCount} participantes na disputa`
                          : "Você está na frente desta disputa"}
                    </p>
                    <p className="text-[10px] text-success font-bold mt-0.5">
                      Segure até o relógio zerar!
                    </p>
                  </div>
                  <CheckCircle2 className="w-5 h-5 text-success shrink-0" />
                </div>
              ) : (
                <div className="flex items-center gap-3 rounded-xl bg-ice px-3 py-2.5">
                  <span className={`h-9 w-9 shrink-0 rounded-full flex items-center justify-center text-xs font-extrabold ${leaderName ? "bg-midnight text-white" : "bg-surface text-muted border border-line"}`}>
                    {initialsOf(leaderName)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] text-muted">{finished ? "Vencedor" : "Na liderança"}</p>
                    <p className="text-sm font-semibold text-ink truncate">
                      {leaderName ? `${leaderName}${leaderPlace ? ` · ${leaderPlace}` : ""}` : "Aguardando o primeiro lance"}
                    </p>
                    {participantsCount > 1 && (
                      <p className="text-[10px] text-muted inline-flex items-center gap-1 mt-0.5">
                        <Users className="w-3 h-3" />
                        {participantsCount} participantes
                      </p>
                    )}
                  </div>
                  {isLeading && <CheckCircle2 className="ml-auto w-5 h-5 text-success shrink-0" />}
                </div>
              )}

              {live && !isLeading && outbidAlert && (
                <div className="rounded-xl border border-danger/40 bg-danger-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 animate-[pop_260ms_ease-out]">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-danger min-w-0">
                    <Zap className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      Você foi superado por {outbidAlert.byName} ({formatBrlFromCents(outbidAlert.priceCents)})!
                    </span>
                  </div>
                  {user && !autobid?.active && (
                    <button
                      type="button"
                      onClick={() => autobidCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-ink underline hover:text-royal cursor-pointer shrink-0"
                    >
                      Ativar lance automático
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}

              {live && (
                <button
                  type="button"
                  disabled={bidding || isLeading}
                  onClick={handleBid}
                  className={
                    isLeading
                      ? "w-full rounded-xl bg-success-50 text-success border border-success/35 py-4 px-5 font-extrabold text-base flex items-center justify-center gap-2"
                      : `btn-primary w-full !py-4 text-base ${outbidAlert ? "ring-2 ring-danger/45 animate-pulse" : ""}`
                  }
                >
                  {bidding ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Registrando lance…
                    </>
                  ) : isLeading ? (
                    "Você está na frente!"
                  ) : (
                    <>
                      <Gavel className="w-5 h-5" />
                      Dar lance · +{formatBrlFromCents(auction.bidIncrementCents || 1)}
                    </>
                  )}
                </button>
              )}

              {feedback && (
                <div
                  className={`rounded-xl px-4 py-3 text-sm font-semibold ${
                    feedback.type === "ok"
                      ? "bg-success-50 text-success border border-success/25"
                      : "bg-danger-50 text-danger border border-danger/25"
                  }`}
                >
                  {feedback.msg}
                </div>
              )}

              {!finished && (
                <p className="text-xs text-muted">
                  Se a disputa encerrar sem vencedor, cada 10 lances pagos viram
                  1 ponto na{" "}
                  <Link href="/loja-recompra" className="text-royal font-semibold underline">
                    Loja de Recompra
                  </Link>
                  .
                </p>
              )}
            </div>
          </div>

          {iWon && (
            <div className="card p-5 border-2 border-success space-y-3">
              <div className="flex items-center gap-2 text-success font-display font-bold text-lg">
                <Trophy className="w-5 h-5" />
                Você arrematou este produto!
              </div>
              {winPayment?.status === "paid" ? (
                <p className="text-sm text-ink font-semibold">
                  Pagamento confirmado! Acompanhe em{" "}
                  <Link href="/minha-conta?aba=premios" className="text-royal underline">
                    Meus produtos
                  </Link>
                  .
                </p>
              ) : (
                <WinChoiceCard
                  auctionId={auction.id}
                  priceCents={auction.priceCents}
                  retailPriceCents={auction.product.retailPriceCents}
                  onPayment={(payment) => {
                    setWinPayment(payment);
                    setModalPayment(payment);
                  }}
                />
              )}
            </div>
          )}

          {finished && (
            <div className="card p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-display font-bold text-ink text-sm">
                  {nextAuction ? "Continue disputando" : "Explore mais oportunidades"}
                </p>
                {nextAuction && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                      nextAuction.status === "live"
                        ? "bg-danger-50 text-danger"
                        : "bg-royal-50 text-royal"
                    }`}
                  >
                    {nextAuction.status === "live" ? "Ao vivo" : "Em breve"}
                  </span>
                )}
              </div>
              {nextAuction ? (
                <Link
                  href={`/leilao/${nextAuction.id}`}
                  className="flex items-center gap-3 rounded-xl border border-line bg-ice p-3 hover:border-royal transition"
                >
                  <img
                    src={nextAuction.productImage}
                    alt={nextAuction.productName}
                    className="h-14 w-14 rounded-lg bg-surface object-contain p-1 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-ink truncate">{nextAuction.productName}</p>
                    <p className="text-xs text-muted mt-0.5">
                      {nextAuction.status === "live" ? (
                        <>
                          Atual: <strong className="font-mono text-ink">{formatBrlFromCents(nextAuction.priceCents)}</strong>
                        </>
                      ) : nextAuction.timeTbd ? (
                        "Próxima vitrine"
                      ) : (
                        formatSchedule(nextAuction.scheduledFor)
                      )}
                    </p>
                  </div>
                  <span className="btn-primary text-xs !py-2 !px-3 shrink-0">
                    Ir para disputa
                    <ArrowRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              ) : (
                <Link href="/leiloes" className="btn-secondary w-full text-sm !py-2.5">
                  Ver todas as disputas
                  <ArrowRight className="w-4 h-4" />
                </Link>
              )}
            </div>
          )}

          {user && (live || auction.status === "scheduled") && (
            <div ref={autobidCardRef} className="card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display font-bold text-ink flex items-center gap-2">
                  <Bot className="w-5 h-5 text-royal" />
                  Lance automático
                </h2>
                {autobid?.active && (
                  <span className="rounded-lg bg-success-50 text-success px-2 py-0.5 text-[11px] font-extrabold">
                    Ligado · {autobid.usedBids}/{autobid.maxBids}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted leading-relaxed">
                Damos lances por você no fim do relógio, até o limite escolhido, mesmo com o site fechado.
              </p>
              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="text-muted">Limite de lances</span>
                  <span className="font-mono font-extrabold text-ink">{autobidQty}</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={300}
                  step={5}
                  value={autobidQty}
                  onChange={(e) => setAutobidQty(Number(e.target.value))}
                  className="w-full accent-royal"
                />
                <div className="flex justify-between gap-1.5 mt-2">
                  {[10, 25, 60, 150].map((qty) => (
                    <button
                      key={qty}
                      type="button"
                      onClick={() => setAutobidQty(qty)}
                      className={`flex-1 rounded-lg py-1 text-xs font-semibold border transition cursor-pointer ${
                        autobidQty === qty ? "border-royal text-royal bg-royal-50" : "border-line text-muted"
                      }`}
                    >
                      {qty}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={savingAutobid}
                  onClick={handleSaveAutobid}
                  className="btn-primary flex-1 text-sm !py-2.5"
                >
                  {autobid?.active ? "Atualizar limite" : "Ligar automático"}
                </button>
                {autobid?.active && (
                  <button type="button" disabled={savingAutobid} onClick={handleStopAutobid} className="btn-secondary text-sm !py-2.5">
                    Parar
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="card p-5 space-y-3">
            <h2 className="font-display font-bold text-ink">Últimos lances</h2>
            {history.length === 0 ? (
              <p className="text-sm text-muted py-4 text-center">Nenhum lance ainda. Seja o primeiro!</p>
            ) : (
              <ul className="space-y-1">
                {history.slice(0, HISTORY_SIZE).map((b, idx) => (
                  <li
                    key={b.id}
                    className={`flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm ${idx === 0 ? "bg-royal-50" : ""}`}
                  >
                    <span className={`h-8 w-8 shrink-0 rounded-full flex items-center justify-center text-[10px] font-extrabold ${idx === 0 ? "bg-royal text-white" : "bg-ice text-ink border border-line"}`}>
                      {initialsOf(b.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-ink truncate">
                        {b.name} <span className="font-normal text-muted">· {b.place}</span>
                      </p>
                      <p className="text-[11px] font-mono text-muted">
                        {new Date(b.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                      </p>
                    </div>
                    <span className="font-mono font-extrabold text-ink shrink-0">{formatBrlFromCents(b.priceCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <PixPaymentModal
        payment={modalPayment}
        onClose={() => setModalPayment(null)}
        onPaid={(paid) => {
          setWinPayment(paid);
          loadDetail();
        }}
      />
    </div>
  );
}
