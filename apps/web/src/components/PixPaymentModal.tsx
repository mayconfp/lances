"use client";

import { formatBrlFromCents, type PaymentDto } from "@lances/shared";
import {
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  PartyPopper,
  QrCode,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface PixPaymentModalProps {
  payment: PaymentDto | null;
  onClose: () => void;
  onPaid: (payment: PaymentDto) => void;
}

export function PixPaymentModal({
  payment: initialPayment,
  onClose,
  onPaid,
}: PixPaymentModalProps) {
  const [payment, setPayment] = useState<PaymentDto | null>(initialPayment);
  const [copied, setCopied] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    setPayment(initialPayment);
    setCopied(false);
    setError(null);
  }, [initialPayment]);

  useEffect(() => {
    if (!payment || payment.status !== "pending") return;
    const tick = () => {
      const diff = Math.max(
        0,
        Math.floor((Date.parse(payment.expiresAt) - Date.now()) / 1000)
      );
      setSecondsLeft(diff);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [payment]);

  useEffect(() => {
    if (!payment || payment.status !== "pending") return;
    const id = setInterval(async () => {
      try {
        const res = await apiFetch<{ payment: PaymentDto }>(
          `/api/payments/${payment.id}`
        );
        setPayment(res.payment);
        if (res.payment.status === "paid") {
          onPaid(res.payment);
        }
      } catch {
        // ignore transient polling errors
      }
    }, 3000);
    return () => clearInterval(id);
  }, [payment, onPaid]);

  if (!payment) return null;

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(payment.pixCopyPaste);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Não foi possível copiar automaticamente. Selecione o código.");
    }
  };

  const handleSimulatePay = async () => {
    setSimulating(true);
    setError(null);
    try {
      const res = await apiFetch<{ payment: PaymentDto }>(
        `/api/dev/payments/${payment.id}/pay`,
        { method: "POST" }
      );
      setPayment(res.payment);
      if (res.payment.status === "paid") {
        onPaid(res.payment);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Erro ao simular pagamento"
      );
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-surface rounded-3xl border border-line shadow-2xl max-w-md w-full max-h-[92vh] overflow-y-auto">
        <div className="bg-midnight text-white px-6 py-4 flex items-center justify-between sticky top-0 z-10">
          <div className="flex items-center gap-2">
            <QrCode className="w-5 h-5 text-cyan" />
            <h3 className="font-display font-bold text-base">
              Pagamento via PIX
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full hover:bg-white/15 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6">
          {payment.status === "paid" ? (
            <div className="text-center py-6">
              <div className="h-16 w-16 rounded-full bg-success-50 text-success flex items-center justify-center mx-auto mb-4">
                <PartyPopper className="w-8 h-8" />
              </div>
              <h4 className="font-display font-extrabold text-2xl text-ink">
                {payment.kind === "token_package"
                  ? "Lances na conta!"
                  : "Arremate pago!"}
              </h4>
              <p className="text-sm text-muted mt-2">
                {payment.kind === "token_package"
                  ? `Recebemos ${formatBrlFromCents(payment.amountCents)} e creditamos ${
                      payment.paidTokens + payment.bonusTokens
                    } lances no seu saldo.`
                  : "Pagamento confirmado! Confira o andamento da entrega em Minha Conta."}
              </p>
              <button
                type="button"
                onClick={onClose}
                className="btn-primary w-full mt-6"
              >
                <CheckCircle2 className="w-5 h-5" />
                Continuar
              </button>
            </div>
          ) : (
            <>
              <div className="text-center mb-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted">
                  Valor a pagar
                </p>
                <p className="font-mono font-extrabold text-3xl text-ink mt-0.5 tabular-nums">
                  {formatBrlFromCents(payment.amountCents)}
                </p>
                {payment.kind === "auction_win" && (payment.shippingFeeCents ?? 0) > 0 && (
                  <p className="text-xs font-semibold text-muted mt-1">
                    Arremate {formatBrlFromCents(payment.amountCents - (payment.shippingFeeCents ?? 0))} + entrega{" "}
                    {formatBrlFromCents(payment.shippingFeeCents ?? 0)}
                  </p>
                )}
                {payment.kind === "token_package" && (
                  <p className="text-xs font-semibold text-royal mt-1">
                    {payment.paidTokens} lances pagos
                    {payment.bonusTokens > 0
                      ? ` + ${payment.bonusTokens} bônus`
                      : ""}
                  </p>
                )}
              </div>

              <div className="flex justify-center mb-4">
                <div className="p-3 rounded-2xl border border-line bg-white shadow-sm">
                  <img
                    src={payment.pixQrCode}
                    alt="QR Code PIX"
                    className="w-44 h-44 object-contain"
                  />
                </div>
              </div>

              <div className="flex items-center justify-center gap-2 text-xs font-bold text-warning bg-warning-50 border border-warning/30 rounded-xl px-3 py-2 mb-4">
                <span className="h-2 w-2 rounded-full bg-warning animate-pulse" />
                <span>
                  Aguardando pagamento · expira em{" "}
                  {String(mins).padStart(2, "0")}:{String(secs).padStart(2, "0")}
                </span>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="pix-copy" className="text-xs font-bold text-muted">
                  PIX Copia e Cola
                </label>
                <div className="flex gap-2">
                  <input
                    id="pix-copy"
                    type="text"
                    readOnly
                    value={payment.pixCopyPaste}
                    className="input-field !font-mono !text-xs flex-1 truncate"
                  />
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="btn-secondary !px-3.5 shrink-0 text-xs"
                  >
                    {copied ? (
                      <>
                        <Check className="w-4 h-4 text-success" />
                        Copiado
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        Copiar
                      </>
                    )}
                  </button>
                </div>
              </div>

              {error && (
                <p className="mt-3 text-xs font-semibold text-danger bg-danger-50 px-3 py-2 rounded-xl">
                  {error}
                </p>
              )}

              {payment.simulated && (
                <button
                  type="button"
                  disabled={simulating}
                  onClick={handleSimulatePay}
                  className="mt-4 w-full inline-flex items-center justify-center gap-2 rounded-xl bg-success hover:opacity-90 text-white font-extrabold text-sm py-3 px-4 transition cursor-pointer disabled:opacity-60"
                >
                  {simulating ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Zap className="w-4 h-4" />
                  )}
                  Simular pagamento aprovado (Dev)
                </button>
              )}

              <p className="mt-3 text-[11px] text-center text-muted">
                Provedor ativo: <strong className="uppercase">{payment.provider}</strong>{" "}
                (verificação automática a cada 3s)
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
