"use client";

import type { ThemeId } from "@lances/shared";
import { CheckCircle2, Palette } from "lucide-react";
import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { useTheme } from "@/lib/theme-context";
import { THEME_OPTIONS } from "@/lib/themes";

/**
 * Aparência do site: o tema escolhido aqui vale para TODOS os visitantes.
 * Clicar numa paleta pré-visualiza só para o admin; "Publicar" grava para todos.
 */
export function AdminAppearanceCard({
  savedTheme,
  onSaved,
}: {
  savedTheme: ThemeId;
  onSaved: () => void;
}) {
  const { theme, applyTheme } = useTheme();
  const [saving, setSaving] = useState(false);
  const previewing = theme !== savedTheme;

  const publish = async () => {
    setSaving(true);
    try {
      await apiFetch("/api/admin/settings", {
        method: "PATCH",
        body: JSON.stringify({ site_theme: theme }),
      });
      onSaved();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao publicar o tema");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-display font-bold text-lg text-ink flex items-center gap-2">
            <Palette className="w-5 h-5 text-royal" />
            Aparência do site
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Clique numa paleta para pré-visualizar (só você vê). Ao publicar, ela vale para todos os
            visitantes e clientes.
          </p>
        </div>
        <div className="flex gap-2">
          {previewing && (
            <button type="button" onClick={() => applyTheme(savedTheme)} className="btn-secondary text-xs">
              Descartar
            </button>
          )}
          <button
            type="button"
            disabled={!previewing || saving}
            onClick={publish}
            className="btn-primary text-xs disabled:opacity-40"
          >
            {saving ? "Publicando…" : previewing ? "Publicar para todos" : "Tema publicado"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {THEME_OPTIONS.map((opt) => {
          const active = theme === opt.id;
          const live = savedTheme === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => applyTheme(opt.id)}
              className={`rounded-2xl border p-3 text-left transition cursor-pointer ${
                active ? "border-royal ring-2 ring-royal/30" : "border-line hover:border-royal/40"
              }`}
            >
              <div className="flex h-10 overflow-hidden rounded-xl border border-black/10">
                {opt.swatches.map((s) => (
                  <span key={s.label} className="flex-1" style={{ backgroundColor: s.hex }} />
                ))}
              </div>
              <p className="mt-2 font-display font-bold text-sm text-ink leading-tight">{opt.name}</p>
              <p className="text-[11px] text-muted">{opt.mode}</p>
              {live && (
                <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-extrabold uppercase text-success">
                  <CheckCircle2 className="w-3 h-3" /> No ar
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
