"use client";

import { formatBrlFromCents } from "@lances/shared";
import { Gavel, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

const TIMER = 15;
const START_CENTS = 14;
const RIVALS = ["Jogador A · SP", "Jogador B · MG", "Jogador C · PR"];

interface Step {
  who: string;
  cents: number;
}

/**
 * Simulação de uma disputa (nada é cobrado). Mostra a "escada" de lances:
 * cada degrau é +R$ 0,01 e reinicia o relógio.
 */
export function InteractiveSimulator() {
  const [timer, setTimer] = useState(TIMER);
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<Step[]>([{ who: RIVALS[0]!, cents: START_CENTS }]);
  const [myBids, setMyBids] = useState(0);
  const top = steps[0]!;
  const youLead = top.who === "Você";

  useEffect(() => {
    if (!running) return;
    if (timer <= 0) {
      setRunning(false);
      return;
    }
    const id = setTimeout(() => setTimer((t) => t - 1), 1000);
    return () => clearTimeout(id);
  }, [running, timer]);

  // Um rival responde nas duas primeiras rodadas, para mostrar a dinâmica.
  useEffect(() => {
    if (!running || !youLead || myBids >= 3 || timer !== 9) return;
    const rival = RIVALS[myBids % RIVALS.length]!;
    setSteps((s) => [{ who: rival, cents: s[0]!.cents + 1 }, ...s].slice(0, 6));
    setTimer(TIMER);
  }, [timer, running, youLead, myBids]);

  const bid = () => {
    setSteps((s) => [{ who: "Você", cents: s[0]!.cents + 1 }, ...s].slice(0, 6));
    setTimer(TIMER);
    setRunning(true);
    setMyBids((n) => n + 1);
  };

  const reset = () => {
    setSteps([{ who: RIVALS[0]!, cents: START_CENTS }]);
    setTimer(TIMER);
    setRunning(false);
    setMyBids(0);
  };

  const won = !running && timer === 0 && youLead;

  return (
    <div className="card p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <span className="rounded-lg bg-cyan-50 text-cyan px-2.5 py-1 text-[11px] font-bold">
            Simulação · nada é cobrado
          </span>
          <button
            type="button"
            onClick={reset}
            className="text-xs font-semibold text-muted hover:text-ink inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Recomeçar
          </button>
        </div>
        <div className="aspect-[4/3] rounded-2xl bg-ice p-6 flex items-center justify-center">
          <img src="/products/iphone-17-pro-max.svg" alt="Smartphone de exemplo" className="w-full h-full object-contain" />
        </div>
        <div>
          <p className="font-display font-bold text-ink">Smartphone de exemplo</p>
          <p className="text-xs text-muted">
            Valor na loja <span className="line-through">R$ 11.299,00</span>
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <div>
          <div className="flex items-end justify-between">
            <p key={top.cents} className="price-pop text-4xl text-ink">
              {formatBrlFromCents(top.cents)}
            </p>
            <span className={`font-mono text-xl font-extrabold tabular-nums ${timer <= 5 ? "text-danger" : "text-royal"}`}>
              {String(timer).padStart(2, "0")}s
            </span>
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-line overflow-hidden">
            <div
              className={`h-full transition-[width] duration-1000 ease-linear ${timer <= 5 ? "bg-danger" : "bg-royal"}`}
              style={{ width: `${(timer / TIMER) * 100}%` }}
            />
          </div>
        </div>

        <ol className="flex-1 space-y-1.5">
          {steps.map((s, i) => (
            <li
              key={`${s.cents}-${s.who}`}
              className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm ${
                i === 0 ? "bg-royal-50 text-ink font-semibold" : "text-muted"
              }`}
            >
              <span>{s.who}</span>
              <span className="font-mono">{formatBrlFromCents(s.cents)}</span>
            </li>
          ))}
        </ol>

        <button type="button" onClick={bid} disabled={youLead && running} className="btn-primary w-full">
          <Gavel className="w-4 h-4" />
          {won ? "Você levou na simulação!" : youLead && running ? "Você está na frente…" : "Dar um lance de teste"}
        </button>
        <p className="text-[11px] text-muted text-center">
          Na disputa real, cada lance usa 1 lance da carteira, sobe R$ 0,01 e reinicia o relógio.
        </p>
      </div>
    </div>
  );
}
