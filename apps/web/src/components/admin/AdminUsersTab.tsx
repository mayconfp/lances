"use client";

import { formatBrlFromCents, type UserPublic } from "@lances/shared";
import { ChevronRight, Loader2, Search, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { AdminPager, FilterChips, type PageInfo } from "./AdminPager";
import { AdminUserDetail, type AdminReferrer } from "./AdminUserDetail";

/** Linha da lista de usuários do admin. */
export type AdminUserRow = UserPublic & {
  referredBy?: AdminReferrer | null;
  city?: string | null;
  rechargedCents?: number;
};

type UserFilter = "all" | "buyers" | "influencers" | "blocked" | "admin";

/** Aba Usuários: lista paginada com busca; clicar abre a ficha completa. */
export function AdminUsersTab({
  affiliates,
  onChanged,
}: {
  affiliates: { userId: string; name: string; code: string }[];
  onChanged: () => void;
}) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<UserFilter>("all");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [info, setInfo] = useState<PageInfo>({ total: 0, page: 1, pageSize: 25 });
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);

  // Busca espera o admin parar de digitar.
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
      const qs = new URLSearchParams({ page: String(page), pageSize: "25", status: filter });
      if (query) qs.set("q", query);
      const r = await apiFetch<{ users: AdminUserRow[] } & PageInfo>(`/api/admin/users?${qs}`);
      setRows(r.users);
      setInfo({ total: r.total, page: r.page, pageSize: r.pageSize });
    } finally {
      setLoading(false);
    }
  }, [page, filter, query]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <h2 className="font-display font-bold text-xl text-ink flex items-center gap-2">
          <Users className="w-5 h-5 text-royal" />
          Usuários ({info.total})
        </h2>
        <div className="relative md:w-96">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por nome, e-mail, usuário, telefone ou CPF"
            className="input-field !pl-9"
          />
        </div>
      </div>

      <FilterChips<UserFilter>
        value={filter}
        onChange={(v) => {
          setFilter(v);
          setPage(1);
        }}
        options={[
          { key: "all", label: "Todos" },
          { key: "buyers", label: "Já recarregaram" },
          { key: "influencers", label: "Influenciadores" },
          { key: "blocked", label: "Bloqueados" },
          { key: "admin", label: "Admins" },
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
              <th className="px-4 py-3 font-bold">Nome / E-mail</th>
              <th className="px-4 py-3 font-bold">Contato</th>
              <th className="px-4 py-3 font-bold">Cidade / UF</th>
              <th className="px-4 py-3 font-bold text-right">Recarregou</th>
              <th className="px-4 py-3 font-bold text-right">Saldo</th>
              <th className="px-4 py-3 font-bold">Afiliado</th>
              <th className="px-4 py-3 font-bold">Situação</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((u) => (
              <tr
                key={u.id}
                onClick={() => setOpenId(u.id)}
                className="cursor-pointer hover:bg-royal-50/50"
              >
                <td className="px-4 py-3">
                  <p className="font-bold text-ink flex items-center gap-1.5">
                    {u.name}
                    {u.isInfluencer && (
                      <span className="rounded-full bg-royal-50 text-royal px-1.5 py-0.5 text-[10px] font-bold">
                        Influenciador
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted">{u.email}</p>
                </td>
                <td className="px-4 py-3 text-xs whitespace-nowrap">{u.phone || "—"}</td>
                <td className="px-4 py-3 text-xs">
                  {u.city ? `${u.city} / ` : ""}
                  {u.state}
                </td>
                <td className="px-4 py-3 text-right font-bold tabular-nums text-success">
                  {formatBrlFromCents(u.rechargedCents ?? 0)}
                </td>
                <td className="px-4 py-3 text-right text-xs font-bold tabular-nums">{u.tokens.total}</td>
                <td className="px-4 py-3 text-xs">{u.referredBy ? u.referredBy.name : "—"}</td>
                <td className="px-4 py-3 text-xs font-bold">
                  {u.isBlocked ? (
                    <span className="text-danger">Bloqueado</span>
                  ) : u.role === "admin" ? (
                    <span className="text-royal">Admin</span>
                  ) : (
                    <span className="text-success">Ativo</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right text-muted">
                  <ChevronRight className="w-4 h-4 inline" />
                </td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-muted">
                  Nenhum usuário encontrado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <AdminPager info={info} onPage={setPage} loading={loading} />
      </div>

      {openId && (
        <AdminUserDetail
          userId={openId}
          affiliates={affiliates}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            load();
            onChanged();
          }}
        />
      )}
    </div>
  );
}
