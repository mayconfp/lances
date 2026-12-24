"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { PageInfo } from "@/components/admin/AdminPager";

/**
 * Lista paginada do painel admin: busca uma página por vez em `path`
 * (a API responde `{ [key]: T[], total, page, pageSize }`).
 */
export function usePagedList<T>(path: string, key: string, pageSize: number, enabled: boolean) {
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<T[]>([]);
  const [info, setInfo] = useState<PageInfo>({ total: 0, page: 1, pageSize });
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const sep = path.includes("?") ? "&" : "?";
      const r = await apiFetch<Record<string, unknown> & PageInfo>(
        `${path}${sep}page=${page}&pageSize=${pageSize}`
      );
      setRows((r[key] as T[]) || []);
      setInfo({ total: Number(r.total) || 0, page: Number(r.page) || page, pageSize: Number(r.pageSize) || pageSize });
    } finally {
      setLoading(false);
    }
  }, [path, key, page, pageSize]);

  useEffect(() => {
    if (enabled) reload().catch(() => {});
  }, [enabled, reload]);

  return { rows, info, page, setPage, reload, loading };
}
