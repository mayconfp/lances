"use client";

import type { ShipmentDto } from "@lances/shared";
import { Loader2, MessageSquarePlus, Star } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

/**
 * Registra uma avaliação que o cliente mandou por fora (ex.: WhatsApp).
 * O admin escolhe a entrega real do cliente; a avaliação sai publicada no nome dele.
 */
export function AdminReviewRegisterCard({ onSaved }: { onSaved: () => void }) {
  const [query, setQuery] = useState("");
  const [shipmentId, setShipmentId] = useState("");
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [consent, setConsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Só entregas já enviadas e ainda sem avaliação (busca feita no servidor).
  const [eligible, setEligible] = useState<ShipmentDto[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({ reviewable: "1", pageSize: "50" });
        if (query.trim()) qs.set("q", query.trim());
        const r = await apiFetch<{ shipments: ShipmentDto[] }>(`/api/admin/shipments?${qs}`);
        if (alive) setEligible(r.shipments);
      } catch {
        if (alive) setEligible([]);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, reloadKey]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      await apiFetch("/api/admin/reviews", {
        method: "POST",
        body: JSON.stringify({ shipmentId, rating, comment, customerConsent: consent }),
      });
      setMsg({ ok: true, text: "Avaliação publicada no nome do cliente." });
      setShipmentId("");
      setComment("");
      setRating(5);
      setConsent(false);
      setReloadKey((k) => k + 1);
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Erro ao registrar" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="card p-5 space-y-4">
      <div>
        <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
          <MessageSquarePlus className="w-5 h-5 text-royal" />
          Registrar avaliação recebida
        </h3>
        <p className="text-xs text-muted mt-1">
          Para avaliações que o cliente mandou por WhatsApp ou outro canal. Escolha a entrega dele e
          cole o texto que ele enviou. A avaliação é publicada no nome do cliente.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-xs font-bold text-ink">Buscar cliente ou produto</label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nome, e-mail ou produto"
            className="input-field"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-bold text-ink">Entrega ({eligible.length})</label>
          <select
            required
            value={shipmentId}
            onChange={(e) => setShipmentId(e.target.value)}
            className="input-field"
          >
            <option value="">Selecione…</option>
            {eligible.map((s) => (
              <option key={s.id} value={s.id}>
                {s.winnerName || "Cliente"} · {s.productName} · {s.status === "delivered" ? "entregue" : "enviado"}
              </option>
            ))}
          </select>
        </div>
      </div>
      {eligible.length === 0 && (
        <p className="text-[11px] text-muted">
          Nenhuma entrega enviada sem avaliação{query ? " para essa busca" : ""}. Só dá para registrar
          avaliação de quem já recebeu um produto.
        </p>
      )}

      <div className="space-y-1">
        <label className="text-xs font-bold text-ink">Nota</label>
        <div className="flex gap-1">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => setRating(n)}
              aria-label={`${n} estrelas`}
              className="cursor-pointer"
            >
              <Star className={`w-6 h-6 ${n <= rating ? "fill-amber-400 text-amber-400" : "text-line"}`} />
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        <label className="text-xs font-bold text-ink">Texto do cliente</label>
        <textarea
          required
          minLength={5}
          maxLength={600}
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="Cole aqui a mensagem que o cliente enviou"
          className="input-field"
        />
        <p className="text-[11px] text-muted text-right">{comment.length}/600</p>
      </div>

      <label className="flex items-start gap-2 text-xs font-semibold text-ink cursor-pointer">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="accent-royal mt-0.5"
        />
        Confirmo que este texto foi enviado pelo próprio cliente e que ele autorizou a publicação.
      </label>

      {msg && (
        <p
          className={`text-xs font-semibold px-3 py-2 rounded-xl ${
            msg.ok ? "bg-success-50 text-success" : "bg-danger-50 text-danger"
          }`}
        >
          {msg.text}
        </p>
      )}

      <button type="submit" disabled={saving || !consent || !shipmentId} className="btn-primary text-sm">
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : "Publicar avaliação"}
      </button>
    </form>
  );
}
