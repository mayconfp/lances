"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renderiza a janela direto no <body>. Dentro do painel há animação com `transform`,
 * que faria um `position: fixed` ficar preso à área do painel (atrás do menu do topo).
 * Fecha com Esc e com clique no fundo escuro; trava a rolagem da página enquanto aberta.
 */
export function ModalPortal({
  onClose,
  children,
  align = "center",
}: {
  onClose: () => void;
  children: ReactNode;
  align?: "center" | "right";
}) {
  const [mounted, setMounted] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    setMounted(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, []);

  if (!mounted) return null;
  return createPortal(
    <div
      className={`fixed inset-0 z-[100] bg-midnight/65 backdrop-blur-sm flex ${
        align === "right" ? "justify-end" : "items-center justify-center p-4"
      }`}
      role="dialog"
      aria-modal="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {children}
    </div>,
    document.body
  );
}
