"use client";

import {
  formatBrlFromCents,
  type AdminFinancialHealthDto,
  type AuctionDto,
  type AuditLogDto,
  type DeliveryVideoDto,
  type AdminPackageDto,
  type PaymentDto,
  type PlatformSettingsDto,
  type ProductDto,
  type ProviderHealthDto,
  type ReviewDto,
} from "@lances/shared";
import {
  Activity,
  Box,
  CreditCard,
  Gavel,
  Loader2,
  Megaphone,
  Settings,
  ShieldCheck,
  Star,
  Truck,
  UserRound,
  Users,
  Wallet,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AdminAuctionsTab, type AuctionStatusFilter } from "@/components/admin/AdminAuctionsTab";
import type { PageInfo } from "@/components/admin/AdminPager";
import {
  AdminAffiliatesTab,
  type AdminAffiliateRow,
  type AdminPayoutRow,
  AdminFinancialTab,
  AdminModerationTab,
  AdminSettingsAuditTab,
} from "@/components/admin/AdminExtraTabs";
import { AdminGatewaysTab } from "@/components/admin/AdminGatewaysTab";
import { AdminIntegrityCard } from "@/components/admin/AdminIntegrityCard";
import { AdminInfluencersTab } from "@/components/admin/AdminInfluencersTab";
import { AdminProductsTab } from "@/components/admin/AdminProductsTab";
import { AdminShipmentsTab } from "@/components/admin/AdminShipmentsTab";
import { AdminUsersTab } from "@/components/admin/AdminUsersTab";
import { apiFetch } from "@/lib/api";
import { usePagedList } from "@/lib/usePagedList";
import { AdminPager } from "@/components/admin/AdminPager";
import { AdminSecurity2faCard } from "@/components/admin/AdminSecurity2faCard";
import { useAuth } from "@/lib/auth-context";

type AdminTab =
  | "overview"
  | "financial"
  | "products"
  | "auctions"
  | "gateways"
  | "moderation"
  | "affiliates"
  | "influencers"
  | "users"
  | "shipments"
  | "settings";

interface AdminOverview {
  users: number;
  liveAuctions: number;
  scheduledAuctions: number;
  finishedAuctions: number;
  revenueCents: number;
  pendingShipments: number;
  presence: { online: number; onAuction: number };
}

/**
 * Porta do painel: quando o servidor exige a verificação em duas etapas e ela ainda não foi
 * ligada, o admin só vê a configuração dela (todas as outras rotas do painel respondem 403).
 */
export default function AdminPage() {
  const { user, loading: authLoading, refreshUser } = useAuth();
  const [gate, setGate] = useState<"checking" | "setup" | "ok">("checking");

  useEffect(() => {
    if (authLoading) return;
    if (!user || user.role !== "admin" || user.twoFactorEnabled) {
      setGate("ok");
      return;
    }
    apiFetch<{ enabled: boolean; required?: boolean }>("/api/admin/security/2fa")
      .then((s) => setGate(s.required && !s.enabled ? "setup" : "ok"))
      .catch(() => setGate("ok"));
  }, [user, authLoading]);

  if (gate === "checking") {
    return (
      <div className="py-16 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando painel Admin…
      </div>
    );
  }
  if (gate === "setup") {
    return (
      <div className="py-10 max-w-2xl mx-auto space-y-4">
        <div className="card p-5 bg-warning-50 border-amber-300">
          <p className="font-bold text-ink">Antes de usar o painel, ligue a verificação em duas etapas.</p>
          <p className="text-sm text-muted mt-1">
            Ela protege o dinheiro da plataforma: mesmo que alguém descubra a sua senha, não entra sem o
            código do seu celular. Leva 1 minuto: instale o Google Authenticator (ou Authy), toque em
            “Configurar”, leia o QR Code e confirme com a senha e o código.
          </p>
        </div>
        <AdminSecurity2faCard
          onEnabled={() => {
            void refreshUser().finally(() => setGate("ok"));
          }}
        />
      </div>
    );
  }
  return <AdminPanel />;
}

function AdminPanel() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [tab, setTab] = useState<AdminTab>("overview");

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [health, setHealth] = useState<AdminFinancialHealthDto | null>(null);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [auctions, setAuctions] = useState<AuctionDto[]>([]);
  const [providers, setProviders] = useState<ProviderHealthDto[]>([]);
  const isAdmin = user?.role === "admin";
  // Listas que crescem: a API devolve uma página por vez.
  const paymentsList = usePagedList<PaymentDto>("/api/admin/payments", "payments", 30, isAdmin);
  const reviewsList = usePagedList<ReviewDto>("/api/admin/reviews", "reviews", 20, isAdmin);
  const videosList = usePagedList<DeliveryVideoDto>("/api/admin/delivery-videos", "videos", 12, isAdmin);
  const affiliatesList = usePagedList<AdminAffiliateRow>("/api/admin/affiliates", "affiliates", 25, isAdmin);
  const payoutsList = usePagedList<AdminPayoutRow>("/api/admin/payouts", "payouts", 20, isAdmin);
  const auditList = usePagedList<AuditLogDto>("/api/admin/audit-logs", "logs", 30, isAdmin);
  const [affiliateOptions, setAffiliateOptions] = useState<{ userId: string; name: string; code: string }[]>([]);
  const listsRef = useRef([paymentsList, reviewsList, videosList, affiliatesList, payoutsList, auditList]);
  listsRef.current = [paymentsList, reviewsList, videosList, affiliatesList, payoutsList, auditList];
  const [auctionsPage, setAuctionsPage] = useState(1);
  const [auctionsStatus, setAuctionsStatus] = useState<AuctionStatusFilter>("all");
  const [auctionsInfo, setAuctionsInfo] = useState<PageInfo>({ total: 0, page: 1, pageSize: 30 });
  const [packages, setPackages] = useState<AdminPackageDto[]>([]);
  const [settings, setSettings] = useState<PlatformSettingsDto | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAuctions = useCallback(async () => {
    const qs = new URLSearchParams({ page: String(auctionsPage), pageSize: "30", status: auctionsStatus });
    const au = await apiFetch<{ auctions: AuctionDto[] } & PageInfo>(`/api/admin/auctions?${qs}`);
    setAuctions(au.auctions);
    setAuctionsInfo({ total: au.total, page: au.page, pageSize: au.pageSize });
  }, [auctionsPage, auctionsStatus]);

  useEffect(() => {
    if (user?.role === "admin") loadAuctions().catch(() => {});
  }, [user, loadAuctions]);

  const auctionsRef = useRef(loadAuctions);
  auctionsRef.current = loadAuctions;

  const loadAll = useCallback(async () => {
    try {
      const [ov, fh, pr, pv, pk, st, ao] = await Promise.all([
        apiFetch<AdminOverview>("/api/admin/overview"),
        apiFetch<AdminFinancialHealthDto>("/api/admin/financial-health"),
        apiFetch<{ products: ProductDto[] }>("/api/admin/products"),
        apiFetch<{ providers: ProviderHealthDto[] }>("/api/admin/providers"),
        apiFetch<{ packages: AdminPackageDto[] }>("/api/admin/packages"),
        apiFetch<{ settings: PlatformSettingsDto }>("/api/admin/settings"),
        apiFetch<{ affiliates: { userId: string; name: string; code: string }[] }>(
          "/api/admin/affiliates/options"
        ),
        auctionsRef.current(),
        ...listsRef.current.map((l) => l.reload()),
      ]);
      setOverview(ov);
      setHealth(fh);
      setProducts(pr.products);
      setProviders(pv.providers);
      setPackages(pk.packages);
      setSettings(st.settings);
      setAffiliateOptions(ao.affiliates);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && (!user || user.role !== "admin")) {
      router.push("/entrar?next=/admin");
      return;
    }
    if (user?.role === "admin") loadAll();
  }, [user, authLoading, router, loadAll]);

  useEffect(() => {
    if (user?.role !== "admin") return;
    const id = setInterval(async () => {
      try {
        const presence = await apiFetch<{ online: number; onAuction: number }>(
          "/api/admin/online"
        );
        setOverview((prev) => (prev ? { ...prev, presence } : prev));
      } catch {
        // ignore
      }
    }, 10000);
    return () => clearInterval(id);
  }, [user]);

  useEffect(() => {
    if (user?.role !== "admin" || tab !== "auctions" || !auctions.some((a) => a.status === "live")) {
      return;
    }
    const id = setInterval(() => {
      loadAuctions().catch(() => {});
    }, 10000);
    return () => clearInterval(id);
  }, [user, tab, auctions, loadAuctions]);

  if (authLoading || loading || !user || user.role !== "admin") {
    return (
      <div className="py-16 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando painel Admin…
      </div>
    );
  }

  const tabs: { key: AdminTab; label: string; icon: typeof Activity }[] = [
    { key: "overview", label: "Visão geral", icon: Activity },
    { key: "financial", label: "Saúde Financeira", icon: Wallet },
    { key: "products", label: "Produtos", icon: Box },
    { key: "auctions", label: "Disputas", icon: Gavel },
    { key: "gateways", label: "Pagamentos & Gateways", icon: CreditCard },
    { key: "moderation", label: "Avaliações & Vídeos", icon: Star },
    { key: "affiliates", label: "Afiliados & Saques", icon: Users },
    { key: "influencers", label: "Influenciadores", icon: Megaphone },
    { key: "users", label: "Usuários", icon: UserRound },
    { key: "shipments", label: "Entregas", icon: Truck },
    { key: "settings", label: "Config & Aparência", icon: Settings },
  ];

  return (
    <div className="py-8 space-y-6 animate-reveal">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-royal">
            <ShieldCheck className="w-4 h-4" />
            Backoffice
          </span>
          <h1 className="font-display font-bold text-3xl text-ink">
            Painel Administrativo
          </h1>
        </div>
        {overview && (
          <div className="inline-flex items-center gap-2.5 rounded-full bg-midnight text-white px-4 py-2 text-xs font-bold shadow-card">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>
              Online agora: <strong>{overview.presence.online}</strong> (
              {overview.presence.onAuction} em sala)
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === t.key
                ? "bg-midnight text-white shadow-sm"
                : "bg-surface text-ink border border-line hover:bg-royal-50"
            }`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && overview && (
        <div className="space-y-4">
        <AdminIntegrityCard />
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          {[
            { label: "Receita líquida confirmada", value: formatBrlFromCents(overview.revenueCents), cls: "text-success" },
            { label: "Disputas ao vivo", value: String(overview.liveAuctions), cls: "text-danger" },
            { label: "Agendadas (aguardando play)", value: String(overview.scheduledAuctions), cls: "text-warning" },
            { label: "Usuários cadastrados", value: String(overview.users), cls: "text-royal" },
            { label: "Arremates finalizados", value: String(overview.finishedAuctions), cls: "text-ink" },
            { label: "Entregas pendentes", value: String(overview.pendingShipments), cls: "text-ink" },
          ].map((k) => (
            <div key={k.label} className="card border-gradient p-6">
              <p className={`font-mono font-extrabold text-3xl tabular-nums ${k.cls}`}>
                {k.value}
              </p>
              <p className="text-xs font-semibold text-muted mt-1">{k.label}</p>
            </div>
          ))}
        </div>
        </div>
      )}

      {tab === "financial" && <AdminFinancialTab health={health} />}
      {tab === "products" && <AdminProductsTab products={products} onRefresh={loadAll} />}
      {tab === "auctions" && (
        <AdminAuctionsTab
          auctions={auctions}
          products={products}
          settings={settings}
          onRefresh={loadAll}
          pageInfo={auctionsInfo}
          statusFilter={auctionsStatus}
          onPage={setAuctionsPage}
          onStatusFilter={(s) => {
            setAuctionsStatus(s);
            setAuctionsPage(1);
          }}
        />
      )}
      {tab === "gateways" && (
        <AdminGatewaysTab
          providers={providers}
          payments={paymentsList.rows}
          onRefresh={loadAll}
          paymentsPager={<AdminPager info={paymentsList.info} onPage={paymentsList.setPage} loading={paymentsList.loading} />}
        />
      )}
      {tab === "moderation" && (
        <AdminModerationTab
          reviews={reviewsList.rows}
          videos={videosList.rows}
          onRefresh={loadAll}
          reviewsPager={<AdminPager info={reviewsList.info} onPage={reviewsList.setPage} loading={reviewsList.loading} />}
          videosPager={<AdminPager info={videosList.info} onPage={videosList.setPage} loading={videosList.loading} />}
        />
      )}
      {tab === "affiliates" && (
        <AdminAffiliatesTab
          packages={packages}
          affiliates={affiliatesList.rows}
          payouts={payoutsList.rows}
          onRefresh={loadAll}
          affiliatesPager={<AdminPager info={affiliatesList.info} onPage={affiliatesList.setPage} loading={affiliatesList.loading} />}
          payoutsPager={<AdminPager info={payoutsList.info} onPage={payoutsList.setPage} loading={payoutsList.loading} />}
        />
      )}
      {tab === "influencers" && (
        <AdminInfluencersTab affiliates={affiliateOptions} onChanged={loadAll} />
      )}
      {tab === "users" && <AdminUsersTab affiliates={affiliateOptions} onChanged={loadAll} />}
      {tab === "shipments" && <AdminShipmentsTab affiliates={affiliateOptions} onChanged={loadAll} />}
      {tab === "settings" && (
        <AdminSettingsAuditTab
          packages={packages}
          settings={settings}
          auditLogs={auditList.rows}
          onRefresh={loadAll}
          auditPager={<AdminPager info={auditList.info} onPage={auditList.setPage} loading={auditList.loading} />}
        />
      )}
    </div>
  );
}
