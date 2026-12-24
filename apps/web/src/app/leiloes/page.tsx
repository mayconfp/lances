"use client";

import type { AuctionDto, WsAuctionMessage } from "@lances/shared";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AuctionCard } from "@/components/AuctionCard";
import { useAuctionWs } from "@/hooks/use-auction-ws";
import { ApiError, apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

type TabKey = "all" | "live" | "scheduled" | "finished";

export default function AuctionsPage() {
  const router = useRouter();
  const { user, updateTokens } = useAuth();
  const [tab, setTab] = useState<TabKey>("all");
  const [live, setLive] = useState<AuctionDto[]>([]);
  const [upcoming, setUpcoming] = useState<AuctionDto[]>([]);
  const [finished, setFinished] = useState<AuctionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [biddingId, setBiddingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{
        live: AuctionDto[];
        upcoming: AuctionDto[];
        finished: AuctionDto[];
      }>("/api/auctions");
      setLive(res.live);
      setUpcoming(res.upcoming);
      setFinished(res.finished);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleWsMessage = useCallback((msg: WsAuctionMessage) => {
    const u = msg.auction;
    setLive((prev) =>
      u.status === "live"
        ? prev.some((a) => a.id === u.id)
          ? prev.map((a) => (a.id === u.id ? u : a))
          : [u, ...prev]
        : prev.filter((a) => a.id !== u.id)
    );
    setUpcoming((prev) =>
      u.status === "scheduled"
        ? prev.some((a) => a.id === u.id)
          ? prev.map((a) => (a.id === u.id ? u : a))
          : [...prev, u]
        : prev.filter((a) => a.id !== u.id)
    );
    if (u.status === "finished") {
      setFinished((prev) => [u, ...prev.filter((a) => a.id !== u.id)]);
    }
  }, []);

  const { clockOffsetMs } = useAuctionWs({
    sub: "all",
    onMessage: handleWsMessage,
    onReconnect: load,
  });

  const handleBid = async (auctionId: string) => {
    if (!user) {
      router.push(`/entrar?next=/leilao/${auctionId}`);
      return;
    }
    setBiddingId(auctionId);
    setError(null);
    try {
      const res = await apiFetch<{
        auction: AuctionDto;
        tokens: typeof user.tokens;
      }>(`/api/auctions/${auctionId}/bid`, {
        method: "POST",
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      updateTokens(res.tokens);
      setLive((prev) =>
        prev.map((a) => (a.id === auctionId ? res.auction : a))
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        router.push("/fichas");
        return;
      }
      setError(err instanceof Error ? err.message : "Erro ao enviar lance");
    } finally {
      setBiddingId(null);
    }
  };

  const tabs: { key: TabKey; label: string; count: number }[] = [
    { key: "all", label: "Todas", count: live.length + upcoming.length + finished.length },
    { key: "live", label: "Ao vivo", count: live.length },
    { key: "scheduled", label: "Em breve", count: upcoming.length },
    { key: "finished", label: "Arrematados", count: finished.length },
  ];

  return (
    <div className="py-8 space-y-6">
      <div>
        <h1 className="font-display font-extrabold text-3xl text-ink">
          Disputas
        </h1>
        <p className="text-sm text-muted mt-1">
          Acompanhe as disputas ao vivo, próximas vitrines e histórico de
          arremates.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition cursor-pointer ${
              tab === t.key
                ? "bg-royal text-white shadow-sm"
                : "bg-surface text-ink border border-line hover:bg-royal-50"
            }`}
          >
            {t.label} ({t.count})
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-xl bg-danger-50 text-danger border border-danger/30 px-4 py-3 text-sm font-semibold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="card h-96 animate-pulse bg-surface" />
          ))}
        </div>
      ) : (
        <div className="space-y-10">
          {(tab === "all" || tab === "live") && live.length > 0 && (
            <section className="space-y-4">
              <h2 className="font-display font-bold text-xl text-ink">
                Ao vivo agora
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {live.map((a) => (
                  <AuctionCard
                    key={a.id}
                    auction={a}
                    clockOffsetMs={clockOffsetMs}
                    currentUserId={user?.bidderKey}
                    bidding={biddingId === a.id}
                    onBid={handleBid}
                  />
                ))}
              </div>
            </section>
          )}

          {(tab === "all" || tab === "scheduled") && upcoming.length > 0 && (
            <section className="space-y-4">
              <h2 className="font-display font-bold text-xl text-ink">
                Próximas disputas
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {upcoming.map((a) => (
                  <AuctionCard key={a.id} auction={a} />
                ))}
              </div>
            </section>
          )}

          {(tab === "all" || tab === "finished") && finished.length > 0 && (
            <section className="space-y-4">
              <h2 className="font-display font-bold text-xl text-ink">
                Arrematados
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                {finished.map((a) => (
                  <AuctionCard key={a.id} auction={a} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
