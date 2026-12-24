"use client";

import { PlayCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/**
 * "Ver vídeo do envio": abre o vídeo (servido pelo R2/CDN) num modal vertical.
 * Nada é baixado até a pessoa clicar, para a página continuar leve.
 */
export function ProofVideoButton({
  url,
  title,
  className = "",
  label = "Ver vídeo do envio",
}: {
  url: string;
  title: string;
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        className={`inline-flex items-center gap-1.5 rounded-full bg-ink/90 text-white px-3 py-1.5 text-xs font-bold shadow hover:bg-ink cursor-pointer ${className}`}
      >
        <PlayCircle className="w-4 h-4" />
        {label}
      </button>
      {open &&
        createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
        >
          <div className="relative w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute -top-10 right-0 text-white/90 hover:text-white inline-flex items-center gap-1 text-sm font-bold cursor-pointer"
            >
              <X className="w-5 h-5" /> Fechar
            </button>
            <video
              src={url}
              controls
              autoPlay
              playsInline
              preload="metadata"
              className="w-full aspect-[9/16] rounded-2xl bg-black object-contain"
            />
            <p className="mt-2 text-center text-xs text-white/80">{title}</p>
          </div>
        </div>,
          document.body
        )}
    </>
  );
}
