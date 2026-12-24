"use client";

import {
  ChevronDown,
  Coins,
  Gift,
  LogOut,
  Megaphone,
  Plus,
  ShieldCheck,
  Sparkles,
  User,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { BrandMark, BrandName } from "./BrandMark";

const NAV_ITEMS = [
  { href: "/", label: "Início" },
  { href: "/leiloes", label: "Disputas" },
  { href: "/vencedores", label: "Vencedores" },
  { href: "/loja-recompra", label: "Recompra" },
  { href: "/bem-vindo", label: "Como funciona" },
];

export function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const handleLogout = async () => {
    await logout();
    router.push("/");
  };

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <header
      className="sticky top-0 z-30 border-b border-line backdrop-blur-xl"
      style={{ backgroundColor: "var(--t-glass)" }}
    >
      <div className="max-w-7xl mx-auto h-16 px-4 flex items-center gap-4">
        <Link href="/" className="flex items-center gap-2.5 shrink-0">
          <BrandMark size={32} />
          <BrandName />
        </Link>

        <nav className="hidden lg:flex items-center gap-1 ml-4 h-full shrink-0">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`relative h-full flex items-center px-3 text-[13px] font-semibold whitespace-nowrap shrink-0 transition ${
                isActive(item.href) ? "text-ink" : "text-muted hover:text-ink"
              }`}
            >
              {item.label}
              {isActive(item.href) && (
                <span className="absolute left-3 right-3 bottom-0 h-[3px] rounded-t-full bg-royal" />
              )}
            </Link>
          ))}
          {user?.isInfluencer && (
            <Link
              href="/afiliado"
              className={`ml-1 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold whitespace-nowrap shrink-0 transition ${
                pathname.startsWith("/afiliado") ? "bg-royal text-white" : "text-royal hover:bg-royal-50"
              }`}
            >
              <Megaphone className="w-3.5 h-3.5 shrink-0" />
              Influenciador
            </Link>
          )}
          {user?.role === "admin" && (
            <Link
              href="/admin"
              className={`ml-1 inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold whitespace-nowrap shrink-0 transition ${
                pathname.startsWith("/admin") ? "bg-midnight text-white" : "text-warning hover:bg-warning-50"
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              Admin
            </Link>
          )}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {user ? (
            <>
              {/* Carteira unificada: lances + pontos + recarregar */}
              <div className="flex items-stretch rounded-xl border border-line bg-surface overflow-hidden">
                <Link
                  href="/minha-conta"
                  className="flex items-center gap-1.5 px-3 py-1.5 hover:bg-royal-50 transition"
                  title="Seus lances"
                >
                  <Coins className="w-4 h-4 text-royal" />
                  <span className="font-mono text-sm font-extrabold text-ink tabular-nums">{user.tokens.total}</span>
                  <span className="hidden sm:inline text-[11px] text-muted">lances</span>
                </Link>
                <Link
                  href="/loja-recompra"
                  className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 border-l border-line hover:bg-royal-50 transition"
                  title="Pontos de recompra"
                >
                  <Sparkles className="w-3.5 h-3.5 text-cyan" />
                  <span className="font-mono text-sm font-extrabold text-ink tabular-nums">{user.tokens.rebuy}</span>
                  <span className="text-[11px] text-muted">pts</span>
                </Link>
                <Link
                  href="/fichas"
                  className="flex items-center gap-1 bg-royal px-3 text-xs font-bold text-white hover:bg-royal-700 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">Recarregar</span>
                </Link>
              </div>

              <div className="relative hidden sm:block" ref={menuRef}>
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-royal-50 transition cursor-pointer"
                  aria-expanded={menuOpen}
                >
                  <span className="h-8 w-8 rounded-full bg-midnight text-white flex items-center justify-center text-xs font-bold">
                    {initials(user.name)}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-muted" />
                </button>
                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-56 card p-1.5 text-sm">
                    <p className="px-3 pt-2 pb-1.5 text-xs text-muted truncate">
                      Olá, <strong className="text-ink">{user.name.split(" ")[0]}</strong>
                    </p>
                    <MenuLink href="/minha-conta" icon={User} label="Minha conta" />
                    {user.isInfluencer ? (
                      <MenuLink href="/afiliado" icon={Megaphone} label="Painel do Influenciador" />
                    ) : (
                      <MenuLink href="/minha-conta?aba=indique" icon={Gift} label="Indique e ganhe" />
                    )}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-danger hover:bg-danger-50 transition cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      Sair
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <Link
                href="/entrar"
                className="px-3 py-2 rounded-xl text-sm font-semibold text-ink hover:bg-royal-50 transition"
              >
                Entrar
              </Link>
              <Link href="/cadastro" className="btn-primary !py-2 !px-4 !text-sm">
                Criar conta
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function MenuLink({ href, icon: Icon, label }: { href: string; icon: typeof User; label: string }) {
  return (
    <Link href={href} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-ink hover:bg-royal-50 transition">
      <Icon className="w-4 h-4 text-muted" />
      {label}
    </Link>
  );
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase() || "?";
}
