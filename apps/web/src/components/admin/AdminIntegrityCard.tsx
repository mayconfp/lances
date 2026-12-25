"use client";

import { AlertTriangle, CheckCircle2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface IntegrityResponse {
  findings: { key: string; kind: string; title: string; text: string }[];
  history: { key: string; kind: string; message: string; createdAt: string }[];
}

/**
 * Conferência automática do dinheiro: mostra o que precisa de atenção agora. Os mesmos avisos
 * vão uma vez para o Telegram dos admins.
 */
export function AdminIntegrityCard() {
  const [data, setData] = useState<IntegrityResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await apiFetch<IntegrityResponse>("/api/admin/integrity"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível carregar a conferência.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const findings = data?.findings ?? [];

  return (
    <div className="card p-5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-display font-bold text-ink">Conferência automática</h3>
          <p className="text-xs text-muted">
            A cada 10 minutos o sistema confere arremates, pagamentos e saques. Cada problema também
            chega uma vez no Telegram dos admins.
          </p>
        </div>
        <button type="button" className="btn-secondary text-xs" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> Conferir agora
        </button>
      </div>

      {error && <p className="text-sm text-danger">{error}</p>}

      {data && findings.length === 0 && (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 className="w-4 h-4" /> Nada para olhar agora.
        </p>
      )}

      {findings.length > 0 && (
        <ul className="space-y-2">
          {findings.map((f) => (
            <li key={f.key} className="rounded-lg border border-warning/40 bg-warning/10 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0" /> {f.title}
              </p>
              <p className="text-xs text-muted mt-1">{f.text}</p>
            </li>
          ))}
        </ul>
      )}

      {data && data.history.length > 0 && (
        <div>
          <button
            type="button"
            className="text-xs text-royal underline"
            onClick={() => setShowHistory((v) => !v)}
          >
            {showHistory ? "Esconder avisos já enviados" : `Ver avisos já enviados (${data.history.length})`}
          </button>
          {showHistory && (
            <ul className="mt-2 space-y-1">
              {data.history.map((h) => (
                <li key={h.key} className="text-xs text-muted">
                  <span className="font-mono">{new Date(h.createdAt).toLocaleString("pt-BR")}</span> — {h.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
