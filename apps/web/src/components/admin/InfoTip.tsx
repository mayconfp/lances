"use client";

import { Info } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const WIDTH = 280;
const GAP = 8;

/**
 * Ícone "i" com explicação flutuante. Abre por clique ou toque (funciona no celular) e
 * por foco do teclado; fecha ao clicar fora, rolar a tela ou apertar Esc.
 * Renderiza em portal com posição fixa para não ser cortado por modais com rolagem.
 */
export function InfoTip({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const vw = window.innerWidth;
    const w = Math.min(WIDTH, vw - 16);
    const left = Math.min(Math.max(8, b.left + b.width / 2 - w / 2), vw - w - 8);
    const above = b.top > 200;
    setPos({ left, top: above ? b.top - GAP : b.bottom + GAP, above });
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const close = (e: Event) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || tipRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onMove = () => setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, place]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={`Explicação: ${title}`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className="inline-flex items-center justify-center rounded-full w-5 h-5 align-middle text-muted hover:text-royal hover:bg-ice cursor-pointer"
      >
        <Info className="w-3.5 h-3.5" />
      </button>
      {open &&
        pos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            style={{
              position: "fixed",
              left: pos.left,
              top: pos.top,
              width: Math.min(WIDTH, window.innerWidth - 16),
              transform: pos.above ? "translateY(-100%)" : undefined,
              zIndex: 1000,
            }}
            className="rounded-xl bg-ink text-white text-xs leading-relaxed p-3 shadow-lift space-y-1.5"
          >
            <p className="font-bold text-[13px]">{title}</p>
            <div className="space-y-1.5 text-white/90">{children}</div>
          </div>,
          document.body
        )}
    </>
  );
}
