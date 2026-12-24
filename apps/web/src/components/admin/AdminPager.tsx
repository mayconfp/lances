"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

export interface PageInfo {
  total: number;
  page: number;
  pageSize: number;
}

/** Rodapé de paginação das listas do painel (a API devolve no máximo uma página por vez). */
export function AdminPager({
  info,
  onPage,
  loading,
}: {
  info: PageInfo;
  onPage: (page: number) => void;
  loading?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(info.total / info.pageSize));
  const from = info.total === 0 ? 0 : (info.page - 1) * info.pageSize + 1;
  const to = Math.min(info.total, info.page * info.pageSize);
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-line text-xs text-muted">
      <span>
        {from}–{to} de <strong className="text-ink">{info.total}</strong>
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={loading || info.page <= 1}
          onClick={() => onPage(info.page - 1)}
          className="inline-flex items-center gap-1 rounded-lg bg-ice px-2.5 py-1.5 font-bold text-ink hover:bg-royal-50 disabled:opacity-40 cursor-pointer disabled:cursor-default"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          Anterior
        </button>
        <span className="tabular-nums font-bold text-ink">
          {info.page} / {pages}
        </span>
        <button
          type="button"
          disabled={loading || info.page >= pages}
          onClick={() => onPage(info.page + 1)}
          className="inline-flex items-center gap-1 rounded-lg bg-ice px-2.5 py-1.5 font-bold text-ink hover:bg-royal-50 disabled:opacity-40 cursor-pointer disabled:cursor-default"
        >
          Próxima
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

/** Botões de filtro (chips) usados no topo das listas. */
export function FilterChips<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { key: T; label: string; count?: number }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          className={`rounded-full px-3 py-1 text-xs font-bold cursor-pointer transition ${
            value === o.key
              ? "bg-midnight text-white"
              : "bg-surface border border-line text-ink hover:bg-royal-50"
          }`}
        >
          {o.label}
          {o.count !== undefined && <span className="ml-1 opacity-70">({o.count})</span>}
        </button>
      ))}
    </div>
  );
}
