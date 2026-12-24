import type { ThemeId } from "@lances/shared";

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  tagline: string;
  mode: "Claro" | "Escuro";
  swatches: { label: string; hex: string }[];
  recommended?: boolean;
}

export const THEME_OPTIONS: ThemeMeta[] = [
  {
    id: "emerald-stone",
    name: "Warm Stone & Emerald",
    tagline: "Fintech editorial claro com grafite arquitetural e esmeralda de alta confiança.",
    mode: "Claro",
    recommended: true,
    swatches: [
      { label: "Canvas", hex: "#F3F3F1" },
      { label: "Superfície", hex: "#FFFFFF" },
      { label: "Âncora", hex: "#0E1111" },
      { label: "Primária", hex: "#059669" },
      { label: "Destaque", hex: "#D97706" },
    ],
  },
  {
    id: "obsidian-mint",
    name: "Obsidian & Mint Precision",
    tagline: "Modo escuro sofisticado com vidro fumê, bordas especulares e menta neon controlada.",
    mode: "Escuro",
    swatches: [
      { label: "Canvas", hex: "#090D11" },
      { label: "Superfície", hex: "#11171E" },
      { label: "Âncora", hex: "#05070A" },
      { label: "Primária", hex: "#10B981" },
      { label: "Destaque", hex: "#F59E0B" },
    ],
  },
  {
    id: "terracotta-sand",
    name: "Sand & Terracotta Studio",
    tagline: "Estética quente e humana de varejo premium, distante de qualquer azul genérico.",
    mode: "Claro",
    swatches: [
      { label: "Canvas", hex: "#F7F3EE" },
      { label: "Superfície", hex: "#FFFFFF" },
      { label: "Âncora", hex: "#1F1916" },
      { label: "Primária", hex: "#C2410C" },
      { label: "Destaque", hex: "#15803D" },
    ],
  },
  {
    id: "titanium-cobalt",
    name: "Titanium & Cyber Teal",
    tagline: "Visual tecnológico ultra-limpo com aço escovado, ciano-petróleo e alta legibilidade.",
    mode: "Escuro",
    swatches: [
      { label: "Canvas", hex: "#0B0F14" },
      { label: "Superfície", hex: "#131A23" },
      { label: "Âncora", hex: "#06090D" },
      { label: "Primária", hex: "#06B6D4" },
      { label: "Destaque", hex: "#22C55E" },
    ],
  },
  {
    id: "ivory-olive",
    name: "Ivory & Botanical Gold",
    tagline: "Luxo discreto com marfim claro, verde oliva profundo e dourado suave para vitrines.",
    mode: "Claro",
    swatches: [
      { label: "Canvas", hex: "#F5F4EF" },
      { label: "Superfície", hex: "#FFFFFF" },
      { label: "Âncora", hex: "#162019" },
      { label: "Primária", hex: "#1E4D3B" },
      { label: "Destaque", hex: "#B45309" },
    ],
  },
];
