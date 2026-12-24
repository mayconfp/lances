"use client";

import { discountPercent, formatBrlFromCents, type AuctionDto } from "@lances/shared";
import { CalendarClock, Gavel, Loader2, Timer } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

interface AuctionCardProps {
  auction: AuctionDto;
  clockOffsetMs?: number;
  currentUserId?: string | null;
  bidding?: boolean;
  onBid?: (auctionId: string) => void;
}

/** Segundos restantes de uma disputa ao vivo, atualizados 4x por segundo. */
export function useRemainingMs(endsAt: string | null, live: boolean, clockOffsetMs = 0) {
  const calc = () => (endsAt ? Math.max(0, Date.parse(endsAt) - (Date.now() + clockOffsetMs)) : 0);
  const [ms, setMs] = useState(calc);
  useEffect(() => {
    setMs(calc());
    if (!live || !endsAt) return;
    const id = window.setInterval(() => setMs(calc()), 250);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endsAt, live, clockOffsetMs]);
  return ms;
}

export function formatSchedule(iso: string | null): string {
  if (!iso) return "Próxima vitrine";
  const d = new Date(iso);
  const day = d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${day.replace(".", "")} · ${time}`;
}

export function initialsOf(name: string | null): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase();
}

function formatCardTime(totalSecs: number): string {
  const s = Math.max(0, totalSecs);
  if (s < 60) return `${String(s).padStart(2, "0")}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

export function AuctionCard({
  auction,
  clockOffsetMs = 0,
  currentUserId,
  bidding = false,
  onBid,
}: AuctionCardProps) {
  const live = auction.status === "live";
  const finished = auction.status === "finished";
  const pctOff = discountPercent(auction.product.retailPriceCents, auction.priceCents);
  const savedCents = Math.max(0, auction.product.retailPriceCents - auction.priceCents);
  const image = auction.product.images[0] || "/products/iphone-17-pro-max.svg";
  const isLeading = Boolean(currentUserId) && auction.lastBidderId === currentUserId;
  const remainingMs = useRemainingMs(auction.endsAt, live, clockOffsetMs);
  const secs = Math.ceil(remainingMs / 1000);
  const progress = live ? Math.min(1, remainingMs / ((auction.timerSeconds || 15) * 1000)) : 0;
  const urgent = live && secs <= 5;
  const person = finished ? auction.winnerName : auction.lastBidderName;
  const place = finished ? auction.winnerPlace : auction.lastBidderPlace;

  return (
    <article className="card card-hover group flex flex-col overflow-hidden">
      <Link href={`/leilao/${auction.id}`} className="relative block">
        <div className="aspect-[5/4] bg-ice flex items-center justify-center p-6 overflow-hidden">
          <img
            src={image}
            alt={auction.product.name}
            className="w-full h-full object-contain transition-transform duration-300 group-hover:scale-[1.04]"
          />
        </div>

        <span
          className={`absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[10px] font-extrabold uppercase tracking-wider shadow-sm ${
            live
              ? "bg-danger text-white"
              : finished
                ? "bg-midnight text-white"
                : "bg-surface text-ink border border-line"
          }`}
        >
          {live && <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />}
          {live ? "Ao vivo" : finished ? "Arrematado" : "Agendado"}
        </span>

        {pctOff > 0 && (
          <span className="absolute bottom-3 left-3 rounded-lg bg-success px-2.5 py-1 text-white shadow-sm">
            <span className="block text-[9px] font-bold uppercase tracking-wider opacity-85">Economia</span>
            <span className="block font-mono text-xs font-extrabold">
              {formatBrlFromCents(savedCents)} · -{pctOff}%
            </span>
          </span>
        )}
      </Link>

      {/* Barra fina do tempo restante, colada na foto */}
      <div className="h-1 bg-line">
        {live && (
          <div
            className={`h-full transition-[width] duration-200 ease-linear ${urgent ? "bg-danger" : "bg-royal"}`}
            style={{ width: `${progress * 100}%` }}
          />
        )}
      </div>

      <div className="p-4 flex flex-col flex-1 gap-3">
        <Link
          href={`/leilao/${auction.id}`}
          className="font-display font-bold text-ink text-[15px] leading-snug line-clamp-2 min-h-[2.6rem] hover:text-royal transition"
        >
          {auction.product.name}
        </Link>

        <div className="flex items-end justify-between gap-2">
          <div>
            <p key={auction.priceCents} className={`price-pop text-2xl ${finished ? "text-success" : "text-ink"}`}>
              {formatBrlFromCents(auction.priceCents)}
            </p>
            <p className="text-[11px] text-muted">
              na loja <span className="line-through">{formatBrlFromCents(auction.product.retailPriceCents)}</span>
            </p>
          </div>
          {live ? (
            <div
              className={`flex items-center gap-1 rounded-lg px-2 py-1 font-mono text-sm font-extrabold tabular-nums ${
                urgent ? "bg-danger-50 text-danger" : "bg-royal-50 text-royal"
              }`}
            >
              <Timer className="w-3.5 h-3.5" />
              {formatCardTime(secs)}
            </div>
          ) : !finished ? (
            <div className="flex items-center gap-1 text-[11px] font-semibold text-muted text-right">
              <CalendarClock className="w-3.5 h-3.5" />
              {auction.timeTbd ? "Próxima vitrine" : formatSchedule(auction.scheduledFor || auction.startsAt)}
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span
            className={`h-7 w-7 shrink-0 rounded-full flex items-center justify-center text-[10px] font-extrabold ${
              person ? "bg-midnight text-white" : "bg-ice text-muted border border-line"
            }`}
          >
            {initialsOf(person)}
          </span>
          <span className="truncate text-muted">
            {person ? (
              <>
                <span className="font-semibold text-ink">{person}</span>
                {place ? ` · ${place}` : ""}
                <span className="block text-[10px]">{finished ? "venceu" : "na liderança"}</span>
              </>
            ) : finished ? (
              "Encerrado sem vencedor"
            ) : (
              "Seja o primeiro a dar lance"
            )}
          </span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted">{auction.bidCount} lances</span>
        </div>

        <div className="mt-auto">
          {live && onBid ? (
            <button
              type="button"
              disabled={bidding || isLeading}
              onClick={() => onBid(auction.id)}
              className={
                isLeading
                  ? "w-full rounded-xl bg-success-50 text-success border border-success/35 py-3 px-4 font-extrabold text-sm cursor-default"
                  : "btn-primary w-full text-sm"
              }
            >
              {bidding ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Enviando…
                </>
              ) : isLeading ? (
                "Você está na frente!"
              ) : (
                <>
                  <Gavel className="w-4 h-4" />
                  Dar lance
                </>
              )}
            </button>
          ) : (
            <Link href={`/leilao/${auction.id}`} className="btn-secondary w-full text-sm !py-2.5">
              {live ? "Entrar na disputa" : finished ? "Ver arremate" : "Ver detalhes"}
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
