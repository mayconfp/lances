/**
 * Símbolo da marca: um selo quadrado com uma seta em degraus subindo
 * (cada lance sobe o preço um degrau). Usa as cores do tema ativo.
 */
export function BrandMark({ size = 32, inverted = false }: { size?: number; inverted?: boolean }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-[10px] shrink-0 ${
        inverted ? "bg-white" : "bg-midnight"
      }`}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} fill="none">
        <path
          d="M4 18h4v-4h4v-4h4V6h4"
          stroke="var(--t-primary)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="20" cy="6" r="2.2" fill="var(--t-accent)" />
      </svg>
    </span>
  );
}

export function BrandName({ inverted = false }: { inverted?: boolean }) {
  return (
    <span
      className={`font-display font-bold text-[17px] tracking-tight ${inverted ? "text-white" : "text-ink"}`}
    >
      Lance<span className="text-royal">Pro</span>
    </span>
  );
}
