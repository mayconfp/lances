"use client";

import { Gavel, Home, Plus, Trophy, User } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Dock flutuante do celular: cartão arredondado solto da borda, com "Recarregar" integrado. */
export function BottomNav() {
  const pathname = usePathname();

  const item = (active: boolean) =>
    `flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[10px] font-semibold transition ${
      active ? "text-royal bg-royal-50" : "text-muted"
    }`;

  return (
    <nav
      className="md:hidden fixed bottom-3 left-3 right-3 z-30 rounded-2xl border border-line shadow-lift backdrop-blur-xl px-2 py-1.5"
      style={{ backgroundColor: "var(--t-glass)", paddingBottom: "max(0.375rem, env(safe-area-inset-bottom))" }}
    >
      <div className="grid grid-cols-5 gap-1 max-w-md mx-auto items-center">
        <Link href="/" className={item(pathname === "/")}>
          <Home className="w-5 h-5" />
          Início
        </Link>
        <Link href="/leiloes" className={item(pathname.startsWith("/leiloes") || pathname.startsWith("/leilao"))}>
          <Gavel className="w-5 h-5" />
          Disputas
        </Link>
        <Link
          href="/fichas"
          className="flex flex-col items-center justify-center gap-0.5 rounded-xl bg-royal py-1.5 text-[10px] font-bold text-white"
        >
          <Plus className="w-5 h-5" />
          Recarregar
        </Link>
        <Link href="/vencedores" className={item(pathname.startsWith("/vencedores"))}>
          <Trophy className="w-5 h-5" />
          Vencedores
        </Link>
        <Link
          href="/minha-conta"
          className={item(pathname.startsWith("/minha-conta") || pathname.startsWith("/entrar"))}
        >
          <User className="w-5 h-5" />
          Conta
        </Link>
      </div>
    </nav>
  );
}
