"use client";

import {
  formatBrlFromCents,
  type PaymentDto,
  type ProviderHealthDto,
} from "@lances/shared";
import { CheckCircle2, RefreshCcw, ShieldAlert, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { apiFetch } from "@/lib/api";

interface AdminGatewaysTabProps {
  providers: ProviderHealthDto[];
  payments: PaymentDto[];
  onRefresh: () => void;
  paymentsPager?: ReactNode;
}

export function AdminGatewaysTab({
  providers,
  payments,
  onRefresh,
  paymentsPager,
}: AdminGatewaysTabProps) {
  const handleReset = async (provider: string) => {
    await apiFetch(`/api/admin/providers/${provider}/reset`, { method: "POST" });
    onRefresh();
  };

  const handleSetPrimary = async (provider: string) => {
    if (!confirm(`Definir "${provider}" como gateway principal para novas cobranças PIX?`)) return;
    try {
      await apiFetch(`/api/admin/providers/${provider}/primary`, { method: "POST" });
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Não foi possível trocar a gateway principal");
    }
  };

  const handleConfirmManual = async (paymentId: string) => {
    if (!confirm("Confirmar manualmente este pagamento como PAGO?")) return;
    await apiFetch(`/api/admin/payments/${paymentId}/confirm-manual`, {
      method: "POST",
    });
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <h2 className="font-display font-bold text-xl text-ink">
          Gateways de Pagamento (Adapter + Circuit Breaker)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {providers.map((p) => (
            <div key={p.provider} className="card p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-display font-bold text-ink">
                      {p.label}
                    </h3>
                    {p.isPrimary && (
                      <span className="rounded-full bg-royal-50 text-royal px-2 py-0.5 text-[10px] font-extrabold uppercase">
                        Ativo
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted mt-0.5">
                    ID: <code>{p.provider}</code> · Prioridade {p.priority} ·{" "}
                    {p.totalCharges} cobranças nesta sessão
                  </p>
                </div>
                {p.status === "active" ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-success-50 text-success px-2.5 py-1 text-xs font-extrabold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Saudável
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-danger-50 text-danger px-2.5 py-1 text-xs font-extrabold">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Desarmado
                  </span>
                )}
              </div>

              {p.lastError && (
                <p className="text-xs bg-danger-50 text-danger rounded-lg p-2">
                  Último erro: {p.lastError}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                {!p.isPrimary && !p.isSimulated && providers.filter((x) => !x.isSimulated).length >= 2 && (
                  <button
                    type="button"
                    onClick={() => handleSetPrimary(p.provider)}
                    className="btn-primary text-xs !py-2"
                  >
                    Usar como principal
                  </button>
                )}
                {p.status === "tripped" && (
                  <button
                    type="button"
                    onClick={() => handleReset(p.provider)}
                    className="btn-secondary text-xs !py-2"
                  >
                    <RefreshCcw className="w-3.5 h-3.5" />
                    Reativar provedor
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-2xl bg-royal-50 border border-royal-100 p-4 text-xs text-ink flex items-start gap-3">
          <Zap className="w-4 h-4 text-royal shrink-0 mt-0.5" />
          <div>
            <strong>Failover automático e troca manual prontos:</strong> com 2 ou mais gateways
            reais registrados em <code>gateway.registry.ts</code> (implementando{" "}
            <code>PaymentGatewayAdapter</code>), se a principal falhar o circuit breaker desvia
            automaticamente para a reserva — e você também pode alternar manualmente aqui usando{" "}
            <strong>Usar como principal</strong>. O webhook unificado escuta em{" "}
            <code>POST /api/webhooks/payments/:provider</code>.
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="font-display font-bold text-xl text-ink">
          Pagamentos
        </h2>
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-ice text-left text-xs uppercase text-muted">
              <tr>
                <th className="px-4 py-3 font-bold">Cliente</th>
                <th className="px-4 py-3 font-bold">Tipo</th>
                <th className="px-4 py-3 font-bold">Valor</th>
                <th className="px-4 py-3 font-bold">Provedor</th>
                <th className="px-4 py-3 font-bold">Status</th>
                <th className="px-4 py-3 font-bold text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {payments.map((pay) => (
                <tr key={pay.id}>
                  <td className="px-4 py-3">
                    <p className="font-bold text-ink">{pay.userName}</p>
                    <p className="text-xs text-muted">{pay.userEmail}</p>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {pay.kind === "token_package"
                      ? `Pacote ${pay.packageName || ""}`
                      : `Arremate: ${pay.auctionProductName || ""}`}
                  </td>
                  <td className="px-4 py-3 font-bold tabular-nums">
                    {formatBrlFromCents(pay.amountCents)}
                  </td>
                  <td className="px-4 py-3 text-xs uppercase font-semibold">
                    {pay.provider}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                        pay.status === "paid"
                          ? "bg-success-50 text-success"
                          : "bg-warning-50 text-amber-700"
                      }`}
                    >
                      {pay.status === "paid" ? "Pago" : "Pendente"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {pay.status === "pending" && (
                      <button
                        type="button"
                        onClick={() => handleConfirmManual(pay.id)}
                        className="text-xs font-bold text-success hover:underline cursor-pointer"
                      >
                        Confirmar manual
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {paymentsPager}
        </div>
      </div>
    </div>
  );
}
