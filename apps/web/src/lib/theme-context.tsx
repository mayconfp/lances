"use client";

import type { ThemeId } from "@lances/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { apiFetch } from "./api";

/**
 * Tema do site é GLOBAL: o admin escolhe em Configurações e vale para todos os
 * visitantes. O localStorage guarda só uma cópia para a página não "piscar"
 * com o tema padrão antes de a configuração chegar.
 */
export const THEME_CACHE_KEY = "lancepro_site_theme";
export const DEFAULT_THEME: ThemeId = "emerald-stone";
const VALID_IDS = new Set<ThemeId>([
  "emerald-stone",
  "obsidian-mint",
  "terracotta-sand",
  "titanium-cobalt",
  "ivory-olive",
]);

interface ThemeContextValue {
  theme: ThemeId;
  /** Aplica um tema na tela atual (o admin usa para pré-visualizar e após salvar). */
  applyTheme: (next: ThemeId) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function paint(theme: ThemeId) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // armazenamento bloqueado: só não guarda a cópia
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeId>(DEFAULT_THEME);

  const applyTheme = useCallback((next: ThemeId) => {
    if (!VALID_IDS.has(next)) return;
    setTheme(next);
    paint(next);
  }, []);

  useEffect(() => {
    try {
      const cached = window.localStorage.getItem(THEME_CACHE_KEY) as ThemeId | null;
      if (cached && VALID_IDS.has(cached)) setTheme(cached);
    } catch {
      // ignore
    }
    apiFetch<{ siteTheme?: ThemeId }>("/api/public-config")
      .then((cfg) => {
        if (cfg.siteTheme && VALID_IDS.has(cfg.siteTheme)) applyTheme(cfg.siteTheme);
      })
      .catch(() => {});
  }, [applyTheme]);

  return <ThemeContext.Provider value={{ theme, applyTheme }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme deve ser usado dentro de ThemeProvider");
  return ctx;
}
