"use client";

import { formatBrlFromCents, type ShipmentDto } from "@lances/shared";
import { Banknote, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";

const PAYOUT_LABEL: Record<string, string> = {
  pending: "Em conferência pela nossa equipe",
  processing: "Enviando o PIX",
  completed: "PIX enviado",
  rejected: "Pedido recusado: fale com o suporte ou envie outra chave",
  failed: "O PIX não foi concluído: confira a chave e envie de novo",
};

/** Em "Meus produtos": ganhador que escolheu dinheiro informa a chave PIX e acompanha o pagamento. */
export function PrizeCashForm({ prize, onDone }: { prize: ShipmentDto; onDone: (msg: string) => void }) {
  const [pixKey, setPixKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cp = prize.cashPayout;
  const canRequest =
    prize.status === "cash_pending" && (!cp || cp.status === "rejected" || cp.status === "failed");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ amountCents: number }>(`/api/me/prizes/${prize.id}/cash-payout`, {
        method: "POST",
        body: JSON.stringify({ pixKey }),
      });
      onDone(`Pedido enviado: ${formatBrlFromCents(r.amountCents)} vão para a sua chave PIX após a conferência.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao enviar a chave PIX");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl bg-success-50/60 border border-success/20 p-3 space-y-2 text-xs">
      <p className="flex items-center gap-1.5 font-bold text-ink">
        <Banknote className="w-4 h-4 text-success" />
        Você escolheu receber em dinheiro
      </p>
      {cp && (
        <p className="text-ink">
          {formatBrlFromCents(cp.amountCents)}
          {cp.feePct !== null && ` (valor de loja menos ${cp.feePct}%)`} · chave {cp.pixKey} ·{" "}
          <strong>{PAYOUT_LABEL[cp.status] ?? cp.status}</strong>
        </p>
      )}
      {canRequest && (
        <form onSubmit={submit} className="flex flex-col sm:flex-row gap-2">
          <input
            value={pixKey}
            onChange={(e) => setPixKey(e.target.value)}
            placeholder="Sua chave PIX (CPF, e-mail, celular ou aleatória do seu CPF)"
            className="input-field !py-2 !text-xs flex-1"
            required
          />
          <button type="submit" disabled={busy} className="btn-primary !py-2 !px-4 text-xs">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : "Receber o valor"}
          </button>
        </form>
      )}
      {error && <p className="font-semibold text-danger">{error}</p>}
      {canRequest && (
        <p className="text-muted">A chave precisa estar no seu CPF. Não enviamos para chaves de outras pessoas.</p>
      )}
    </div>
  );
}
