"use client";

import {
  discountPercent,
  formatBrlFromCents,
  type AuctionDto,
} from "@lances/shared";
import { Award, MapPin, ShieldCheck, Trophy } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ProofVideoButton } from "@/components/ProofVideoButton";
import { apiFetch } from "@/lib/api";

export default function WinnersPage() {
  const [winners, setWinners] = useState<AuctionDto[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<{ winners: AuctionDto[] }>("/api/transparency")
      .then((res) => setWinners(res.winners))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="py-10 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-success">
            <Award className="w-4 h-4" />
            Auditoria pública
          </span>
          <h1 className="font-display font-extrabold text-3xl text-ink mt-1">
            Mural de vencedores
          </h1>
          <p className="text-sm text-muted mt-1">
            Todos os arremates concluídos na plataforma com valores reais e
            economia comprovada.
          </p>
        </div>
        <Link href="/leiloes" className="btn-primary text-sm">
          <Trophy className="w-4 h-4" />
          Ver disputas ao vivo
        </Link>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="card h-80 animate-pulse" />
          ))}
        </div>
      ) : winners.length === 0 ? (
        <div className="card p-10 text-center text-muted">
          Nenhum arremate concluído ainda.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {winners.map((item) => {
            const pct = discountPercent(
              item.product.retailPriceCents,
              item.priceCents
            );
            return (
              <div key={item.id} className="card card-hover overflow-hidden flex flex-col">
                <div className="p-4 pb-2 relative">
                  <Link href={`/leilao/${item.id}`} className="block">
                    {item.proofVideoUrl && (
                      <span className="absolute top-3 left-3 z-10 rounded-full bg-success-50 text-success px-2.5 py-0.5 text-[11px] font-extrabold">
                        Envio confirmado
                      </span>
                    )}
                    <span className="absolute top-3 right-3 z-10 rounded-full bg-success text-white px-2.5 py-0.5 text-[11px] font-extrabold">
                      -{pct}% OFF
                    </span>
                    <div className="aspect-[4/3] rounded-xl bg-gradient-to-b from-ice to-surface p-3 flex items-center justify-center">
                      <img
                        src={item.product.images[0] || "/products/iphone-17-pro-max.svg"}
                        alt={item.product.name}
                        loading="lazy"
                        className="w-full h-full object-contain drop-shadow-lg"
                      />
                    </div>
                  </Link>
                  {item.proofVideoUrl && (
                    <ProofVideoButton
                      url={item.proofVideoUrl}
                      title={`Envio: ${item.product.name}`}
                      className="absolute bottom-4 right-6"
                    />
                  )}
                </div>
                <Link href={`/leilao/${item.id}`} className="p-4 pt-2 flex flex-col flex-1">
                  <h2 className="font-display font-bold text-ink text-sm line-clamp-2 min-h-[2.5rem]">
                    {item.product.name}
                  </h2>
                  <div className="mt-2 flex items-baseline gap-2">
                    <span className="font-display font-extrabold text-xl text-success tabular-nums">
                      {formatBrlFromCents(item.priceCents)}
                    </span>
                    <span className="text-xs text-muted line-through">
                      {formatBrlFromCents(item.product.retailPriceCents)}
                    </span>
                  </div>
                  <div className="mt-auto pt-3 border-t border-line flex items-center justify-between text-xs text-muted">
                    <span className="inline-flex items-center gap-1 font-semibold text-ink truncate">
                      <MapPin className="w-3.5 h-3.5 text-royal shrink-0" />
                      {item.winnerName} · {item.winnerPlace}
                    </span>
                    <span className="tabular-nums shrink-0">
                      {item.bidCount} lances
                    </span>
                  </div>
                </Link>
              </div>
            );
          })}
        </div>
      )}

      <div className="card p-5 flex items-center gap-3 text-xs text-muted">
        <ShieldCheck className="w-5 h-5 text-royal shrink-0" />
        <span>
          O desconto exibido compara o valor final do arremate com o valor de
          mercado do produto novo. Cada lance utilizado é registrado de forma
          auditável no banco de dados.
        </span>
      </div>
    </div>
  );
}
