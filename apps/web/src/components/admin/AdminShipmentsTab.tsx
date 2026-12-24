"use client";

import { formatBrlFromCents, type ShipmentDto } from "@lances/shared";
import { Loader2, Search, Truck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { AdminPager, FilterChips, type PageInfo } from "./AdminPager";
import { AdminUserDetail, SHIPMENT_STATUS_LABEL } from "./AdminUserDetail";

type ShipFilter = "open" | "all" | ShipmentDto["status"];

const FILTER_TO_QUERY: Record<ShipFilter, string> = {
  open: "awaiting_payment,awaiting_address,preparing,shipped,cash_pending",
  all: "",
  awaiting_payment: "awaiting_payment",
  awaiting_address: "awaiting_address",
  preparing: "preparing",
  shipped: "shipped",
  delivered: "delivered",
  canceled: "canceled",
  cash_pending: "cash_pending",
  cash_paid: "cash_paid",
};

const PAYOUT_STATUS: Record<string, string> = {
  pending: "aguardando você pagar",
  processing: "enviando",
  completed: "pago",
  rejected: "recusado",
  failed: "falhou",
};

type Draft = { carrier: string; trackingCode: string; status: ShipmentDto["status"] };

/** Aba Entregas: lista paginada por status, com rastreio. */
export function AdminShipmentsTab({
  affiliates,
  onChanged,
}: {
  affiliates: { userId: string; name: string; code: string }[];
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState<ShipFilter>("open");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<ShipmentDto[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [info, setInfo] = useState<PageInfo>({ total: 0, page: 1, pageSize: 25 });
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [openUserId, setOpenUserId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: "25" });
      if (FILTER_TO_QUERY[filter]) qs.set("status", FILTER_TO_QUERY[filter]);
      if (query) qs.set("q", query);
      const r = await apiFetch<
        { shipments: ShipmentDto[]; statusCounts: Record<string, number> } & PageInfo
      >(`/api/admin/shipments?${qs}`);
      setRows(r.shipments);
      setCounts(r.statusCounts);
      setInfo({ total: r.total, page: r.page, pageSize: r.pageSize });
      setDrafts({});
    } finally {
      setLoading(false);
    }
  }, [page, filter, query]);

  useEffect(() => {
    load();
  }, [load]);

  const draftOf = (s: ShipmentDto): Draft =>
    drafts[s.id] || { carrier: s.carrier, trackingCode: s.trackingCode, status: s.status };

  const setDraft = (s: ShipmentDto, patch: Partial<Draft>) =>
    setDrafts((prev) => ({ ...prev, [s.id]: { ...draftOf(s), ...patch } }));

  const save = async (s: ShipmentDto) => {
    setSavingId(s.id);
    try {
      await apiFetch(`/api/admin/shipments/${s.id}`, {
        method: "PATCH",
        body: JSON.stringify(draftOf(s)),
      });
      await load();
      onChanged();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao salvar entrega");
    } finally {
      setSavingId(null);
    }
  };

  const openCount =
    (counts.awaiting_payment || 0) +
    (counts.awaiting_address || 0) +
    (counts.preparing || 0) +
    (counts.shipped || 0) +
    (counts.cash_pending || 0);
  const allCount = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <h2 className="font-display font-bold text-xl text-ink flex items-center gap-2">
          <Truck className="w-5 h-5 text-royal" />
          Entregas e rastreio
        </h2>
        <div className="relative md:w-96">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por produto, cliente, e-mail ou rastreio"
            className="input-field !pl-9"
          />
        </div>
      </div>

      <FilterChips<ShipFilter>
        value={filter}
        onChange={(v) => {
          setFilter(v);
          setPage(1);
        }}
        options={[
          { key: "open", label: "Em aberto", count: openCount },
          { key: "awaiting_payment", label: "Aguard. pagamento", count: counts.awaiting_payment || 0 },
          { key: "awaiting_address", label: "Falta endereço", count: counts.awaiting_address || 0 },
          { key: "preparing", label: "Preparando", count: counts.preparing || 0 },
          { key: "shipped", label: "Enviado", count: counts.shipped || 0 },
          { key: "delivered", label: "Entregue", count: counts.delivered || 0 },
          { key: "cash_pending", label: "Dinheiro: aguardando", count: counts.cash_pending || 0 },
          { key: "cash_paid", label: "Pago em dinheiro", count: counts.cash_paid || 0 },
          { key: "canceled", label: "Cancelado", count: counts.canceled || 0 },
          { key: "all", label: "Todas", count: allCount },
        ]}
      />

      <div className="card overflow-x-auto relative">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-surface/60">
            <Loader2 className="w-5 h-5 animate-spin text-royal" />
          </div>
        )}
        <table className="w-full text-sm">
          <thead className="bg-ice text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-4 py-3 font-bold">Produto / Cliente</th>
              <th className="px-4 py-3 font-bold">Valor</th>
              <th className="px-4 py-3 font-bold">Endereço</th>
              <th className="px-4 py-3 font-bold">Status</th>
              <th className="px-4 py-3 font-bold">Transportadora</th>
              <th className="px-4 py-3 font-bold">Código rastreio</th>
              <th className="px-4 py-3 font-bold text-right">Salvar</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((s) => {
              const d = draftOf(s);
              const a = s.addressSnapshot as unknown as Record<string, string> | null;
              return (
                <tr key={s.id}>
                  <td className="px-4 py-3">
                    <p className="font-bold text-ink">{s.productName}</p>
                    <button
                      type="button"
                      onClick={() => setOpenUserId(s.userId)}
                      className="text-xs text-royal hover:underline cursor-pointer text-left"
                    >
                      {s.winnerName} · {s.winnerEmail}
                    </button>
                    <p className="text-[10px] text-muted">
                      atualizado {new Date(s.updatedAt).toLocaleDateString("pt-BR")}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-bold text-success tabular-nums whitespace-nowrap">
                    {s.source === "rebuy_store" ? "Pontos" : formatBrlFromCents(s.finalPriceCents)}
                    {s.deliveryChoice === "cash" && (
                      <span className="block mt-0.5 rounded-full bg-success-50 px-2 py-0.5 text-[10px] font-bold text-success w-fit">
                        quer dinheiro
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-muted max-w-[220px]">
                    {a
                      ? `${a.street ?? ""}, ${a.number ?? ""} — ${a.city ?? ""}/${a.state ?? ""} · ${a.cep ?? ""}`
                      : "—"}
                  </td>
                  {s.deliveryChoice === "cash" && s.status !== "awaiting_payment" ? (
                    <td colSpan={4} className="px-4 py-3 text-xs">
                      <span className="font-bold text-ink">{SHIPMENT_STATUS_LABEL[s.status]}</span>
                      {s.cashPayout ? (
                        <span className="text-muted">
                          {" "}
                          · prêmio {formatBrlFromCents(s.cashPayout.amountCents)} para a chave {s.cashPayout.pixKey} (
                          {PAYOUT_STATUS[s.cashPayout.status] ?? s.cashPayout.status})
                        </span>
                      ) : (
                        <span className="text-muted"> · o ganhador ainda não informou a chave PIX</span>
                      )}
                      <span className="block text-[10px] text-muted">O pagamento é feito em Afiliados &amp; Saques.</span>
                    </td>
                  ) : (
                  <>
                  <td className="px-4 py-3">
                    <select
                      value={d.status}
                      onChange={(e) => setDraft(s, { status: e.target.value as ShipmentDto["status"] })}
                      className="input-field !py-1.5 !text-xs !w-40"
                    >
                      {(Object.keys(SHIPMENT_STATUS_LABEL) as ShipmentDto["status"][])
                        .filter((k) => k !== "cash_pending" && k !== "cash_paid")
                        .map((k) => (
                        <option key={k} value={k}>
                          {SHIPMENT_STATUS_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <input
                      type="text"
                      value={d.carrier}
                      placeholder="Correios / Jadlog"
                      onChange={(e) => setDraft(s, { carrier: e.target.value })}
                      className="input-field !py-1.5 !text-xs !w-36"
                    />
                  </td>
                  <td className="px-4 py-3">
                    <input
                      type="text"
                      value={d.trackingCode}
                      placeholder="SX123456789BR"
                      onChange={(e) => setDraft(s, { trackingCode: e.target.value })}
                      className="input-field !py-1.5 !text-xs !font-mono !w-36"
                    />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      disabled={savingId === s.id || !drafts[s.id]}
                      onClick={() => save(s)}
                      className="btn-primary !py-1.5 !px-3 text-xs disabled:opacity-40"
                    >
                      {savingId === s.id ? "…" : "Atualizar"}
                    </button>
                  </td>
                  </>
                  )}
                </tr>
              );
            })}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-muted">
                  Nenhuma entrega aqui.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <AdminPager info={info} onPage={setPage} loading={loading} />
      </div>

      {openUserId && (
        <AdminUserDetail
          userId={openUserId}
          affiliates={affiliates}
          onClose={() => setOpenUserId(null)}
          onChanged={() => {
            load();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
