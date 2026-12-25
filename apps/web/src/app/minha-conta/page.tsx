"use client";

import {
  formatBrlFromCents,
  formatCep,
  type AddressDto,
  type AuctionDto,
  type PaymentDto,
  type ShipmentDto,
} from "@lances/shared";
import {
  Coins,
  CreditCard,
  Gavel,
  Gift,
  LayoutDashboard,
  Loader2,
  MapPin,
  Megaphone,
  Package,
  QrCode,
  KeyRound,
  Shield,
  Sparkles,
  Star,
  Trophy,
  Video,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import { AccountLimitsTab } from "@/components/account/AccountLimitsTab";
import { AccountSecurityTab } from "@/components/account/AccountSecurityTab";
import { AccountReferralsTab } from "@/components/account/AccountReferralsTab";
import { PixPaymentModal } from "@/components/PixPaymentModal";
import { PrizeCashForm } from "@/components/PrizeCashForm";
import { WinChoiceCard } from "@/components/WinChoiceCard";
import { MEDIA_ACCEPT, uploadMedia } from "@/lib/upload";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

type AccountTab =
  | "inicio"
  | "premios"
  | "compras"
  | "indique"
  | "endereco"
  | "limites"
  | "seguranca";

const SHIPMENT_LABELS: Record<
  ShipmentDto["status"],
  { label: string; cls: string }
> = {
  awaiting_payment: { label: "Aguardando pagamento", cls: "bg-warning-50 text-warning" },
  awaiting_address: { label: "Falta o endereço", cls: "bg-danger-50 text-danger" },
  preparing: { label: "Preparando envio", cls: "bg-royal-50 text-royal" },
  shipped: { label: "Enviado", cls: "bg-cyan-50 text-cyan" },
  delivered: { label: "Entregue", cls: "bg-success-50 text-success" },
  canceled: { label: "Cancelado", cls: "bg-ice text-muted" },
  cash_pending: { label: "Receber em dinheiro", cls: "bg-success-50 text-success" },
  cash_paid: { label: "Pago em dinheiro", cls: "bg-success-50 text-success" },
};

function AccountContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { user, loading: authLoading, refreshUser } = useAuth();
  const initialTab = (params.get("aba") as AccountTab) || "inicio";
  const [tab, setTab] = useState<AccountTab>(initialTab);

  const [overview, setOverview] = useState<{
    totalBids: number;
    bids30: number;
    totalWins: number;
    packagesCents: number;
    activeAuctions: (AuctionDto & { leading: boolean })[];
  } | null>(null);
  const [prizes, setPrizes] = useState<ShipmentDto[]>([]);
  const [payments, setPayments] = useState<PaymentDto[]>([]);
  const [address, setAddress] = useState<AddressDto>({
    cep: "",
    street: "",
    number: "",
    complement: "",
    district: "",
    city: "",
    state: "SP",
  });
  const [savingAddr, setSavingAddr] = useState(false);
  const [addrMsg, setAddrMsg] = useState<{ type: "ok" | "error"; msg: string } | null>(null);
  const [lookingUpCep, setLookingUpCep] = useState(false);
  const [modalPayment, setModalPayment] = useState<PaymentDto | null>(null);

  // Review / Video forms
  const [reviewDraft, setReviewDraft] = useState<{ shipmentId: string; rating: number; comment: string } | null>(null);
  const [videoDraft, setVideoDraft] = useState<{
    shipmentId: string;
    url: string;
    file: File | null;
    consent: boolean;
  } | null>(null);
  const [videoProgress, setVideoProgress] = useState<number | null>(null);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [prizeMsg, setPrizeMsg] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!user) return;
    const [ov, pr, pay] = await Promise.all([
      apiFetch<typeof overview>("/api/me/overview"),
      apiFetch<{ prizes: ShipmentDto[]; address: AddressDto | null }>("/api/me/prizes"),
      apiFetch<{ payments: PaymentDto[] }>("/api/me/payments"),
    ]);
    setOverview(ov);
    setPrizes(pr.prizes);
    setPayments(pay.payments);
    if (pr.address) {
      setAddress({ ...pr.address, cep: formatCep(pr.address.cep) });
    }
  }, [user]);

  useEffect(() => {
    const qTab = params.get("aba") as AccountTab | null;
    if (qTab) setTab(qTab);
  }, [params]);

  useEffect(() => {
    if (!authLoading && !user) {
      router.push("/entrar?next=/minha-conta");
      return;
    }
    if (user) loadAll();
  }, [user, authLoading, router, loadAll]);

  const handleLookupCep = async () => {
    const clean = address.cep.replace(/\D/g, "");
    if (clean.length !== 8) return;
    setLookingUpCep(true);
    try {
      const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
      const data = (await res.json()) as {
        erro?: boolean;
        logradouro?: string;
        bairro?: string;
        localidade?: string;
        uf?: string;
      };
      if (!data.erro) {
        setAddress((prev) => ({
          ...prev,
          street: data.logradouro || prev.street,
          district: data.bairro || prev.district,
          city: data.localidade || prev.city,
          state: data.uf || prev.state,
        }));
      }
    } finally {
      setLookingUpCep(false);
    }
  };

  const handleSaveAddress = async (e: FormEvent) => {
    e.preventDefault();
    setSavingAddr(true);
    setAddrMsg(null);
    try {
      await apiFetch("/api/me/address", {
        method: "PUT",
        body: JSON.stringify(address),
      });
      setAddrMsg({ type: "ok", msg: "Endereço salvo com sucesso!" });
      loadAll();
    } catch (err) {
      setAddrMsg({
        type: "error",
        msg: err instanceof Error ? err.message : "Erro ao salvar endereço",
      });
    } finally {
      setSavingAddr(false);
    }
  };

  const handleSendReview = async (e: FormEvent) => {
    e.preventDefault();
    if (!reviewDraft) return;
    await apiFetch("/api/me/reviews", {
      method: "POST",
      body: JSON.stringify(reviewDraft),
    });
    setPrizeMsg("Avaliação enviada para moderação!");
    setReviewDraft(null);
    loadAll();
  };

  const handleSendVideo = async (e: FormEvent) => {
    e.preventDefault();
    if (!videoDraft) return;
    if (!videoDraft.file && !videoDraft.url.trim()) {
      setVideoError("Escolha o arquivo do vídeo ou cole um link.");
      return;
    }
    setVideoError(null);
    try {
      let payload: Record<string, unknown>;
      if (videoDraft.file) {
        // O vídeo vai direto do celular/computador para o armazenamento (R2).
        setVideoProgress(0);
        const done = await uploadMedia(videoDraft.file, "delivery_video", {
          refId: videoDraft.shipmentId,
          onProgress: setVideoProgress,
        });
        payload = { uploadId: done.uploadId, consentMarketing: videoDraft.consent };
      } else {
        payload = { videoUrl: videoDraft.url.trim(), consentMarketing: videoDraft.consent };
      }
      const res = await apiFetch<{ message: string }>(
        `/api/me/delivery-videos/${videoDraft.shipmentId}`,
        { method: "POST", body: JSON.stringify(payload) }
      );
      setPrizeMsg(res.message);
      setVideoDraft(null);
      loadAll();
    } catch (err) {
      setVideoError(err instanceof Error ? err.message : "Erro ao enviar o vídeo");
    } finally {
      setVideoProgress(null);
    }
  };

  if (authLoading || !user) {
    return (
      <div className="py-16 text-center text-muted flex items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" />
        Carregando sua conta…
      </div>
    );
  }

  const menu: { key: AccountTab; label: string; icon: typeof LayoutDashboard }[] = [
    { key: "inicio", label: "Visão geral", icon: LayoutDashboard },
    { key: "premios", label: "Meus produtos", icon: Package },
    { key: "compras", label: "Compras", icon: CreditCard },
    ...(!user.isInfluencer
      ? [{ key: "indique" as const, label: "Indique e ganhe", icon: Gift }]
      : []),
    { key: "endereco", label: "Endereço", icon: MapPin },
    { key: "limites", label: "Participação responsável", icon: Shield },
    { key: "seguranca", label: "Senha e acesso", icon: KeyRound },
  ];

  return (
    <div className="py-8 grid grid-cols-1 md:grid-cols-[235px_1fr] gap-6 items-start">
      <aside className="card border-gradient p-3 space-y-1 md:sticky md:top-20">
        <div className="px-3 py-2.5 mb-2 border-b border-line">
          <p className="font-display font-bold text-ink text-sm truncate">
            {user.name}
          </p>
          <p className="text-xs text-muted truncate">{user.email}</p>
        </div>
        {menu.map((item) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                active
                  ? "bg-royal text-white shadow-sm"
                  : "text-muted hover:text-ink hover:bg-royal-50"
              }`}
            >
              <item.icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
        {user.isInfluencer && (
          <Link
            href="/afiliado"
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold text-royal hover:bg-royal-50 transition"
          >
            <Megaphone className="w-4 h-4 shrink-0" />
            <span className="truncate">Painel do Influenciador</span>
          </Link>
        )}
      </aside>

      <section className="space-y-6 min-w-0">
        {tab === "inicio" && (
          <>
            <div>
              <h1 className="font-display font-bold text-2xl text-ink">
                Olá, {user.name.split(" ")[0]}!
              </h1>
              <p className="text-sm text-muted">
                Acompanhe seus saldos, pontos de recompra e disputas ativas.
              </p>
            </div>

            {!user.pixVerified && !user.allowCourtesy && (
              <div className="rounded-2xl bg-warning-50 border border-warning/35 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs font-semibold text-warning">
                  Sua conta ainda não tem um PIX confirmado. Faça sua primeira
                  recarga para liberar lances nas disputas ao vivo.
                </p>
                <Link href="/fichas" className="btn-primary text-xs !py-2 shrink-0">
                  Ativar conta
                </Link>
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="card p-5">
                <Coins className="w-5 h-5 text-royal mb-2" />
                <p className="font-mono font-extrabold text-3xl text-ink tabular-nums">
                  {user.tokens.total}
                </p>
                <p className="text-xs font-semibold text-muted mt-0.5">
                  Lances disponíveis
                </p>
                <p className="text-[11px] text-muted mt-1">
                  {user.tokens.paid}P · {user.tokens.bonus}B · {user.tokens.courtesy}C
                </p>
              </div>
              <Link href="/loja-recompra" className="card card-hover p-5">
                <Sparkles className="w-5 h-5 text-success mb-2" />
                <p className="font-mono font-extrabold text-3xl text-success tabular-nums">
                  {user.tokens.rebuy}
                </p>
                <p className="text-xs font-semibold text-muted mt-0.5">
                  Pontos de recompra
                </p>
              </Link>
              <div className="card p-5">
                <Gavel className="w-5 h-5 text-royal mb-2" />
                <p className="font-mono font-extrabold text-3xl text-ink tabular-nums">
                  {overview?.totalBids ?? 0}
                </p>
                <p className="text-xs font-semibold text-muted mt-0.5">
                  Lances dados ({overview?.bids30 ?? 0} em 30d)
                </p>
              </div>
              <div className="card p-5">
                <Trophy className="w-5 h-5 text-warning mb-2" />
                <p className="font-mono font-extrabold text-3xl text-ink tabular-nums">
                  {overview?.totalWins ?? 0}
                </p>
                <p className="text-xs font-semibold text-muted mt-0.5">
                  Produtos arrematados
                </p>
              </div>
            </div>

            <div className="card p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display font-bold text-lg text-ink">
                  Disputas em que você está
                </h2>
                <Link href="/fichas" className="btn-primary text-xs !py-2 !px-3.5">
                  Comprar lances
                </Link>
              </div>
              {!overview || overview.activeAuctions.length === 0 ? (
                <p className="text-sm text-muted">
                  Nenhuma disputa ao vivo com lance seu agora.{" "}
                  <Link href="/leiloes" className="text-royal font-bold underline">
                    Ver disputas
                  </Link>
                </p>
              ) : (
                <div className="space-y-3">
                  {overview.activeAuctions.map((a) => (
                    <Link
                      key={a.id}
                      href={`/leilao/${a.id}`}
                      className="flex items-center justify-between gap-4 p-3 rounded-xl border border-line hover:bg-ice transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={a.product.images[0] || "/products/iphone-17-pro-max.svg"}
                          alt={a.product.name}
                          className="w-12 h-12 rounded-lg object-contain bg-ice p-1"
                        />
                        <div className="min-w-0">
                          <p className="font-bold text-sm text-ink truncate">
                            {a.product.name}
                          </p>
                          <span
                            className={`text-[11px] font-extrabold ${
                              a.leading ? "text-success" : "text-danger"
                            }`}
                          >
                            {a.leading ? "Você está na frente" : "Alguém passou você"}
                          </span>
                        </div>
                      </div>
                      <span className="font-mono font-extrabold text-royal">
                        {formatBrlFromCents(a.priceCents)}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {tab === "premios" && (
          <div className="space-y-4">
            <h1 className="font-display font-bold text-2xl text-ink">
              Meus produtos
            </h1>
            {prizeMsg && (
              <p className="rounded-xl bg-success-50 text-success px-4 py-3 text-xs font-bold">
                {prizeMsg}
              </p>
            )}
            {prizes.length === 0 ? (
              <div className="card p-8 text-center text-muted text-sm">
                Nenhum produto arrematado ou resgatado ainda.
              </div>
            ) : (
              <div className="space-y-4">
                {prizes.map((p) => {
                  const st = SHIPMENT_LABELS[p.status];
                  return (
                    <div key={p.id} className="card p-5 space-y-3">
                      <div className="flex flex-col sm:flex-row gap-4 sm:items-center">
                        <img
                          src={p.productImage || "/products/iphone-17-pro-max.svg"}
                          alt={p.productName}
                          className="w-20 h-20 rounded-xl bg-ice p-2 object-contain shrink-0"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-display font-bold text-ink text-base">
                              {p.productName}
                            </h3>
                            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${st.cls}`}>
                              {st.label}
                            </span>
                            {p.source === "rebuy_store" && (
                              <span className="rounded-full bg-success-50 text-success px-2 py-0.5 text-[10px] font-bold">
                                Recompra
                              </span>
                            )}
                          </div>
                          {p.isManual && (
                            <p className="text-xs text-muted">
                              {p.source === "rebuy_store"
                                ? p.manualPointsSpent
                                  ? `Resgate com ${p.manualPointsSpent.toLocaleString("pt-BR")} pontos`
                                  : "Resgate na loja de recompra"
                                : `Arremate: ${formatBrlFromCents(p.finalPriceCents)}`}
                              {p.manualBidsUsed ? ` · ${p.manualBidsUsed} lances` : ""}
                              {p.wonAt
                                ? ` · ${new Date(p.wonAt).toLocaleDateString("pt-BR")}`
                                : ""}
                            </p>
                          )}
                          {p.trackingCode && (
                            <p className="text-xs font-semibold text-ink">
                              Rastreio ({p.carrier}):{" "}
                              <code className="bg-ice px-2 py-0.5 rounded font-mono">
                                {p.trackingCode}
                              </code>
                            </p>
                          )}
                        </div>
                      </div>

                      {p.status === "awaiting_payment" && p.auctionId && (
                        <WinChoiceCard
                          auctionId={p.auctionId}
                          priceCents={p.finalPriceCents}
                          retailPriceCents={p.retailPriceCents}
                          initialChoice={p.deliveryChoice ?? "product"}
                          onPayment={(payment) => setModalPayment(payment)}
                          compact
                        />
                      )}
                      {p.deliveryChoice === "cash" && p.status !== "awaiting_payment" && (
                        <PrizeCashForm
                          prize={p}
                          onDone={(msg) => {
                            setPrizeMsg(msg);
                            loadAll();
                          }}
                        />
                      )}

                      {p.deliveryChoice !== "cash" && (
                      <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
                        {!p.reviewId && (
                          <button
                            type="button"
                            onClick={() =>
                              setReviewDraft({ shipmentId: p.id, rating: 5, comment: "" })
                            }
                            className="btn-secondary !py-1.5 !px-3 text-xs"
                          >
                            <Star className="w-3.5 h-3.5 text-warning" />
                            Avaliar produto
                          </button>
                        )}
                        {!p.deliveryVideoStatus && (
                          <button
                            type="button"
                            onClick={() =>
                              setVideoDraft({ shipmentId: p.id, url: "", file: null, consent: true })
                            }
                            className="btn-secondary !py-1.5 !px-3 text-xs"
                          >
                            <Video className="w-3.5 h-3.5 text-royal" />
                            Enviar unboxing (+10 lances)
                          </button>
                        )}
                      </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {reviewDraft && (
              <form onSubmit={handleSendReview} className="card p-5 space-y-3">
                <h3 className="font-display font-bold text-ink">
                  Avaliar entrega
                </h3>
                <select
                  value={reviewDraft.rating}
                  onChange={(e) =>
                    setReviewDraft({ ...reviewDraft, rating: Number(e.target.value) })
                  }
                  className="input-field !w-36"
                >
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n} estrela{n > 1 ? "s" : ""}
                    </option>
                  ))}
                </select>
                <textarea
                  required
                  minLength={5}
                  rows={3}
                  value={reviewDraft.comment}
                  onChange={(e) =>
                    setReviewDraft({ ...reviewDraft, comment: e.target.value })
                  }
                  placeholder="Conte como foi sua experiência…"
                  className="input-field"
                />
                <div className="flex gap-2">
                  <button type="submit" className="btn-primary text-xs">
                    Enviar avaliação
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewDraft(null)}
                    className="btn-secondary text-xs"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            )}

            {videoDraft && (
              <form onSubmit={handleSendVideo} className="card p-5 space-y-3">
                <h3 className="font-display font-bold text-ink">
                  Enviar vídeo do produto recebido (+10 lances bônus)
                </h3>
                <p className="text-xs text-muted">
                  Grave em pé (vertical), mostrando a caixa e o produto. MP4 ou MOV, até 300 MB.
                </p>
                <input
                  type="file"
                  accept={MEDIA_ACCEPT.video}
                  disabled={videoProgress !== null}
                  onChange={(e) =>
                    setVideoDraft({ ...videoDraft, file: e.target.files?.[0] || null, url: "" })
                  }
                  className="input-field !py-2 text-xs"
                />
                {!videoDraft.file && (
                  <input
                    type="url"
                    value={videoDraft.url}
                    onChange={(e) => setVideoDraft({ ...videoDraft, url: e.target.value })}
                    placeholder="…ou cole um link (YouTube, Drive) https://..."
                    className="input-field"
                  />
                )}
                {videoProgress !== null && (
                  <div className="space-y-1">
                    <div className="h-2 rounded-full bg-ice overflow-hidden">
                      <div className="h-full bg-royal transition-all" style={{ width: `${videoProgress}%` }} />
                    </div>
                    <p className="text-[11px] text-muted">Enviando… {videoProgress}%</p>
                  </div>
                )}
                {videoError && <p className="text-xs text-danger">{videoError}</p>}
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={videoDraft.consent}
                    onChange={(e) =>
                      setVideoDraft({ ...videoDraft, consent: e.target.checked })
                    }
                    className="accent-royal"
                  />
                  Autorizo o uso promocional do vídeo (requisito para +10 lances bônus)
                </label>
                <div className="flex gap-2">
                  <button type="submit" disabled={videoProgress !== null} className="btn-primary text-xs">
                    {videoProgress !== null ? "Enviando…" : "Enviar vídeo"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setVideoDraft(null)}
                    className="btn-secondary text-xs"
                  >
                    Cancelar
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {tab === "compras" && (
          <div className="space-y-4">
            <h1 className="font-display font-bold text-2xl text-ink">
              Minhas compras
            </h1>
            {payments.length === 0 ? (
              <div className="card p-8 text-center text-muted text-sm">
                Nenhuma compra realizada ainda.
              </div>
            ) : (
              <div className="card overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-ice text-left text-xs uppercase text-muted">
                    <tr>
                      <th className="px-4 py-3 font-bold">Descrição</th>
                      <th className="px-4 py-3 font-bold">Valor</th>
                      <th className="px-4 py-3 font-bold">Status</th>
                      <th className="px-4 py-3 font-bold">Data</th>
                      <th className="px-4 py-3 font-bold text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {payments.map((pay) => (
                      <tr key={pay.id}>
                        <td className="px-4 py-3 font-semibold text-ink">
                          {pay.kind === "token_package"
                            ? `Pacote ${pay.packageName || ""} · ${pay.paidTokens + pay.bonusTokens} lances`
                            : `Arremate: ${pay.auctionProductName || ""}`}
                        </td>
                        <td className="px-4 py-3 font-mono font-bold">
                          {formatBrlFromCents(pay.amountCents)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                              pay.status === "paid"
                                ? "bg-success-50 text-success"
                                : pay.status === "refunded"
                                  ? "bg-danger-50 text-danger"
                                  : "bg-warning-50 text-warning"
                            }`}
                          >
                            {pay.status === "paid"
                              ? "Pago"
                              : pay.status === "refunded"
                                ? "Estornado"
                                : "Pendente"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted">
                          {new Date(pay.createdAt).toLocaleString("pt-BR")}
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                          {pay.status === "pending" && (
                            <button
                              type="button"
                              onClick={() => setModalPayment(pay)}
                              className="text-xs font-bold text-royal hover:underline cursor-pointer"
                            >
                              Ver PIX
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === "indique" &&
          (user.isInfluencer ? (
            <div className="card p-6 space-y-3 text-center">
              <Megaphone className="w-8 h-8 text-royal mx-auto" />
              <h2 className="font-display font-bold text-lg text-ink">
                Você tem uma conta de Influenciador
              </h2>
              <p className="text-xs text-muted max-w-md mx-auto">
                O programa Indique e ganhe (lances e pontos) é exclusivo para usuários comuns.
                Use o Painel do Influenciador para copiar seu link, acompanhar quem entrou e ver seus ganhos de CPA e Revshare.
              </p>
              <Link href="/afiliado" className="btn-primary text-xs">
                Abrir Painel do Influenciador
              </Link>
            </div>
          ) : (
            <AccountReferralsTab />
          ))}

        {tab === "endereco" && (
          <div className="space-y-4">
            <h1 className="font-display font-bold text-2xl text-ink">
              Endereço de entrega
            </h1>
            <form onSubmit={handleSaveAddress} className="card p-6 space-y-4 max-w-xl">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-ink">
                    CEP {lookingUpCep && <span className="text-royal">(buscando…)</span>}
                  </label>
                  <input
                    type="text"
                    required
                    value={address.cep}
                    onChange={(e) =>
                      setAddress((a) => ({ ...a, cep: formatCep(e.target.value) }))
                    }
                    onBlur={handleLookupCep}
                    className="input-field"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-ink">UF</label>
                  <input
                    type="text"
                    required
                    maxLength={2}
                    value={address.state}
                    onChange={(e) =>
                      setAddress((a) => ({
                        ...a,
                        state: e.target.value.toUpperCase(),
                      }))
                    }
                    className="input-field"
                  />
                </div>
              </div>
              <input
                type="text"
                required
                placeholder="Rua / Avenida"
                value={address.street}
                onChange={(e) =>
                  setAddress((a) => ({ ...a, street: e.target.value }))
                }
                className="input-field"
              />
              <div className="grid grid-cols-2 gap-4">
                <input
                  type="text"
                  required
                  placeholder="Número"
                  value={address.number}
                  onChange={(e) =>
                    setAddress((a) => ({ ...a, number: e.target.value }))
                  }
                  className="input-field"
                />
                <input
                  type="text"
                  placeholder="Complemento"
                  value={address.complement}
                  onChange={(e) =>
                    setAddress((a) => ({ ...a, complement: e.target.value }))
                  }
                  className="input-field"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <input
                  type="text"
                  required
                  placeholder="Bairro"
                  value={address.district}
                  onChange={(e) =>
                    setAddress((a) => ({ ...a, district: e.target.value }))
                  }
                  className="input-field"
                />
                <input
                  type="text"
                  required
                  placeholder="Cidade"
                  value={address.city}
                  onChange={(e) =>
                    setAddress((a) => ({ ...a, city: e.target.value }))
                  }
                  className="input-field"
                />
              </div>
              {addrMsg && (
                <p
                  className={`text-xs font-semibold rounded-xl px-3 py-2 ${
                    addrMsg.type === "ok"
                      ? "bg-success-50 text-success"
                      : "bg-danger-50 text-danger"
                  }`}
                >
                  {addrMsg.msg}
                </p>
              )}
              <button type="submit" disabled={savingAddr} className="btn-primary">
                {savingAddr ? "Salvando…" : "Salvar endereço"}
              </button>
            </form>
          </div>
        )}

        {tab === "limites" && <AccountLimitsTab />}
        {tab === "seguranca" && <AccountSecurityTab />}
      </section>

      <PixPaymentModal
        payment={modalPayment}
        onClose={() => setModalPayment(null)}
        onPaid={() => loadAll()}
      />
    </div>
  );
}

export default function AccountPage() {
  return (
    <Suspense fallback={<div className="py-16 text-center text-muted">Carregando…</div>}>
      <AccountContent />
    </Suspense>
  );
}
