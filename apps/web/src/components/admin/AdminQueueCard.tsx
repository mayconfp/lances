"use client";

import { formatBrlFromCents } from "@lances/shared";
import { ArrowDown, ArrowUp, ChevronsUp, ListOrdered, RefreshCw, Repeat, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface QueueItem {
  auctionId: string;
  position: number;
  autoRequeue: boolean;
  openingSeconds: number | null;
  maxDurationSeconds: number | null;
  revenueMultiplier: number;
  targetRevenueCents: number;
  timerSeconds: number;
  product: { id: string; name: string; stock: number; retailPriceCents: number; image: string | null };
  blockedReason: string | null;
}

interface QueueResponse {
  items: QueueItem[];
  queueEnabled: boolean;
  maxLiveAuctions: number;
  liveCount: number;
}

function formatDuration(secs: number | null): string {
  if (!secs) return "reta final direto";
  if (secs >= 86400) return `${(secs / 86400).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dia(s)`;
  if (secs >= 3600) return `${(secs / 3600).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} h`;
  return `${Math.round(secs / 60)} min`;
}

/** Fila automática: o sistema coloca a próxima disputa no ar sempre que abrir vaga. */
export function AdminQueueCard({ refreshKey, onChanged }: { refreshKey: number; onChanged: () => void }) {
  const [data, setData] = useState<QueueResponse | null>(null);
  const [maxDraft, setMaxDraft] = useState("2");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await apiFetch<QueueResponse>("/api/admin/queue");
    setData(r);
    setMaxDraft(String(r.maxLiveAuctions));
  }, []);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [load, refreshKey]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Não foi possível concluir");
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = (patch: { queue_enabled?: boolean; max_live_auctions?: number }) =>
    run(() => apiFetch("/api/admin/settings", { method: "PATCH", body: JSON.stringify(patch) }));

  const action = (id: string, act: "remove" | "top" | "requeue_on" | "requeue_off") =>
    run(() => apiFetch(`/api/admin/auctions/${id}/queue`, { method: "POST", body: JSON.stringify({ action: act }) }));

  const move = (index: number, dir: -1 | 1) => {
    if (!data) return;
    const ids = data.items.map((i) => i.auctionId);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    void run(() => apiFetch("/api/admin/queue/reorder", { method: "POST", body: JSON.stringify({ auctionIds: ids }) }));
  };

  if (!data) return <div className="card p-5 text-sm text-muted">Carregando fila…</div>;

  const maxNum = Number(maxDraft);
  const maxValid = Number.isInteger(maxNum) && maxNum >= 1 && maxNum <= 50;

  return (
    <div className="card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ListOrdered className="w-5 h-5 text-royal" />
          <div>
            <p className="font-display font-bold text-ink">Fila automática</p>
            <p className="text-xs text-muted">
              Quando uma disputa termina, a próxima da fila entra no ar sozinha, a qualquer hora.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-bold text-muted">
            Ao vivo agora: <span className="text-ink">{data.liveCount}</span>
          </span>
          <label className="flex items-center gap-1.5 text-xs font-bold text-ink">
            Salas ao vivo
            <input
              type="number"
              min={1}
              max={50}
              value={maxDraft}
              onChange={(e) => setMaxDraft(e.target.value)}
              className="input-field !w-16 !py-1 text-center"
            />
          </label>
          {maxValid && maxNum !== data.maxLiveAuctions && (
            <button
              type="button"
              disabled={busy}
              onClick={() => saveSettings({ max_live_auctions: maxNum })}
              className="rounded-lg bg-royal text-white px-2.5 py-1 text-xs font-bold cursor-pointer"
            >
              Salvar
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => saveSettings({ queue_enabled: !data.queueEnabled })}
            className={`rounded-full px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
              data.queueEnabled ? "bg-success text-white" : "bg-surface border border-line text-muted"
            }`}
          >
            {data.queueEnabled ? "Fila ligada" : "Fila desligada"}
          </button>
          <button type="button" onClick={() => void load()} title="Atualizar" className="text-muted hover:text-ink cursor-pointer">
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {!data.queueEnabled && data.items.length > 0 && (
        <p className="rounded-xl bg-warning-50 text-warning px-3 py-2 text-xs font-bold">
          A fila está desligada: nada entra no ar sozinho até você ligar.
        </p>
      )}

      {data.items.length === 0 ? (
        <p className="text-sm text-muted">
          Nenhuma disputa na fila. Ao criar uma disputa, marque &quot;Colocar na fila automática&quot;, ou use
          &quot;Subir de novo&quot; numa disputa encerrada.
        </p>
      ) : (
        <ol className="space-y-2">
          {data.items.map((it, idx) => (
            <li
              key={it.auctionId}
              className={`flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2 ${
                it.blockedReason ? "border-warning/40 bg-warning-50/40" : "border-line"
              }`}
            >
              <span className="w-6 text-center font-mono text-xs font-extrabold text-muted">{idx + 1}</span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold text-ink">{it.product.name}</p>
                <p className="text-[11px] text-muted">
                  Na loja {formatDuration(it.openingSeconds)} · meta{" "}
                  {it.targetRevenueCents > 0
                    ? formatBrlFromCents(it.targetRevenueCents)
                    : `${it.revenueMultiplier}x (${formatBrlFromCents(Math.round(it.product.retailPriceCents * it.revenueMultiplier))})`}{" "}
                  · estoque {it.product.stock}
                  {it.blockedReason && <span className="ml-1 font-bold text-warning">· {it.blockedReason} (pulada)</span>}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => action(it.auctionId, it.autoRequeue ? "requeue_off" : "requeue_on")}
                title="Se não bater a meta, volta para o fim da fila"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-bold cursor-pointer ${
                  it.autoRequeue ? "bg-royal-50 text-royal" : "bg-surface border border-line text-muted"
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                {it.autoRequeue ? "Volta p/ fila" : "Não volta"}
              </button>
              <div className="flex items-center gap-1">
                <button type="button" disabled={busy || idx === 0} onClick={() => action(it.auctionId, "top")} title="Mandar para o topo" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30 cursor-pointer">
                  <ChevronsUp className="w-4 h-4" />
                </button>
                <button type="button" disabled={busy || idx === 0} onClick={() => move(idx, -1)} title="Subir" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30 cursor-pointer">
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button type="button" disabled={busy || idx === data.items.length - 1} onClick={() => move(idx, 1)} title="Descer" className="rounded p-1 text-muted hover:text-ink disabled:opacity-30 cursor-pointer">
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button type="button" disabled={busy} onClick={() => action(it.auctionId, "remove")} title="Tirar da fila (fica agendada)" className="rounded p-1 text-danger hover:bg-danger-50 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
