"use client";

import { Clock } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface AuctionTimerProps {
  endsAt: string | null;
  status: "scheduled" | "live" | "finished" | "canceled";
  clockOffsetMs?: number;
  timerSeconds?: number;
  size?: "sm" | "lg";
  onCriticalTick?: (secondsLeft: number) => void;
}

function formatHms(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}

/**
 * Cronômetro Radial SVG autoral (15s) — substitui o bloco simples e diferencia
 * visualmente a sala do Lance Pro. Transiciona Esmeralda -> Âmbar -> Coral nos últimos 5s.
 */
export function AuctionTimer({
  endsAt,
  status,
  clockOffsetMs = 0,
  timerSeconds = 15,
  size = "sm",
  onCriticalTick,
}: AuctionTimerProps) {
  const [remainingMs, setRemainingMs] = useState<number>(() => {
    if (!endsAt) return 0;
    return Date.parse(endsAt) - (Date.now() + clockOffsetMs);
  });
  const lastTickRef = useRef<number | null>(null);
  const onCriticalTickRef = useRef(onCriticalTick);
  onCriticalTickRef.current = onCriticalTick;

  useEffect(() => {
    if (!endsAt || status !== "live") return;
    const update = () => {
      setRemainingMs(Date.parse(endsAt) - (Date.now() + clockOffsetMs));
    };
    update();
    const id = setInterval(update, 100);
    return () => clearInterval(id);
  }, [endsAt, status, clockOffsetMs]);

  useEffect(() => {
    if (status !== "live" || remainingMs <= 0 || remainingMs > 5000) {
      lastTickRef.current = null;
      return;
    }
    const sec = Math.ceil(remainingMs / 1000);
    if (sec >= 1 && sec <= 5 && sec !== lastTickRef.current) {
      lastTickRef.current = sec;
      onCriticalTickRef.current?.(sec);
    }
  }, [status, remainingMs]);

  if (status === "finished") {
    return (
      <div
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-royal-50 text-royal font-display font-bold w-full ${
          size === "lg" ? "px-4 py-3 text-base" : "px-3 py-2 text-xs"
        }`}
      >
        <Clock className="w-4 h-4" />
        <span>ENCERRADO</span>
      </div>
    );
  }

  if (status === "scheduled") {
    return (
      <div
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-ice border border-line text-muted font-bold w-full ${
          size === "lg" ? "px-4 py-3 text-base" : "px-3 py-2 text-xs"
        }`}
      >
        <Clock className="w-4 h-4" />
        <span>Aguardando início</span>
      </div>
    );
  }

  if (status === "canceled") {
    return (
      <div className="inline-flex items-center justify-center rounded-xl bg-ice text-muted font-bold px-3 py-2 text-xs w-full">
        Cancelado
      </div>
    );
  }

  if (remainingMs <= 0) {
    const pastMs = Math.abs(remainingMs);
    const label =
      pastMs < 1000
        ? "Conferindo últimos lances…"
        : pastMs < 2000
          ? "Validando recebimentos…"
          : "Confirmando arremate…";
    return (
      <div
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-warning-50 text-warning border border-warning/35 font-bold animate-pulse w-full ${
          size === "lg" ? "px-4 py-3 text-base" : "px-3 py-2 text-xs"
        }`}
      >
        <Clock className="w-4 h-4 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
    );
  }

  const totalMs = Math.max(1000, timerSeconds * 1000);
  const progress = Math.max(0, Math.min(1, remainingMs / totalMs));
  const urgent = remainingMs <= 5000;
  const caution = !urgent && remainingMs <= 9000;
  const urgentSec = urgent ? Math.max(1, Math.ceil(remainingMs / 1000)) : 0;

  const r = size === "lg" ? 18 : 13;
  const box = size === "lg" ? 44 : 32;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - progress);
  const strokeColor = urgent
    ? "var(--t-danger)"
    : caution
      ? "var(--t-warning)"
      : "var(--t-primary)";

  return (
    <div
      className={`flex items-center justify-between gap-3 rounded-2xl border transition-all duration-200 ${
        urgent
          ? "bg-danger-50 border-danger/45 text-danger ring-2 ring-danger/35 shadow-sm"
          : "bg-midnight border-white/10 text-white"
      } ${size === "lg" ? "px-4 py-2.5 w-full" : "px-3 py-1.5 w-full"}`}
    >
      <div className="flex items-center gap-2.5">
        <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} className="-rotate-90 shrink-0">
          <circle
            cx={box / 2}
            cy={box / 2}
            r={r}
            fill="none"
            stroke={urgent ? "rgba(220,38,38,0.2)" : "rgba(255,255,255,0.16)"}
            strokeWidth={size === "lg" ? 4 : 3}
          />
          <circle
            cx={box / 2}
            cy={box / 2}
            r={r}
            fill="none"
            stroke={strokeColor}
            strokeWidth={size === "lg" ? 4 : 3}
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={offset}
            className="transition-[stroke-dashoffset] duration-100 ease-linear"
          />
        </svg>
        <div className="text-left leading-tight">
          <p className={`text-[10px] font-bold uppercase tracking-wider ${urgent ? "text-danger" : "text-white/60"}`}>
            {urgent ? "Últimos segundos!" : "Cronômetro oficial"}
          </p>
          <p
            key={urgent ? `u-${urgentSec}` : "normal"}
            className={`font-mono font-extrabold tabular-nums inline-block ${
              urgent ? "animate-[pop_260ms_ease-out]" : ""
            } ${size === "lg" ? "text-2xl" : "text-base"}`}
          >
            {formatHms(remainingMs)}
          </p>
        </div>
      </div>

      <span
        className={`h-2.5 w-2.5 rounded-full shrink-0 ${
          urgent ? "bg-danger animate-ping" : caution ? "bg-warning" : "bg-emerald-400 animate-pulse"
        }`}
      />
    </div>
  );
}
