import { ArrowRight, CheckCircle2, Clock, ShieldCheck, Sparkles } from "lucide-react";
import Link from "next/link";
import { InteractiveSimulator } from "@/components/InteractiveSimulator";

export default function WelcomePage() {
  return (
    <div className="py-10 space-y-10 animate-reveal">
      <section className="bg-midnight text-white rounded-3xl p-8 md:p-12 text-center space-y-5 relative overflow-hidden">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-success/20 text-emerald-300 border border-success/40 px-3.5 py-1 text-xs font-extrabold uppercase">
          <Sparkles className="w-3.5 h-3.5" />
          Bem-vindo ao Lance Pro
        </span>
        <h1 className="font-display font-bold text-3xl sm:text-5xl max-w-3xl mx-auto leading-tight">
          Veja como uma disputa funciona antes de dar seu primeiro lance.
        </h1>
        <p className="text-white/75 max-w-2xl mx-auto text-sm sm:text-base leading-relaxed">
          Cada lance soma R$ 0,01 e reinicia o relógio para 15 segundos. Se a
          disputa encerrar sem vencedor, cada 10 lances pagos viram 1 ponto na
          Loja de Recompra.
        </p>
        <div className="flex flex-wrap justify-center gap-3 pt-2">
          <Link href="/cadastro" className="btn-beam">
            <span>Criar conta verificada</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
          <Link href="/leiloes" className="btn-secondary !bg-white/10 !text-white !border-white/20">
            Ver disputas
          </Link>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-display font-bold text-2xl text-ink">Teste agora, sem gastar nada</h2>
        <InteractiveSimulator />
      </section>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {[
          {
            icon: Clock,
            title: "Cronômetro no servidor",
            desc: "O tempo é controlado pelo nosso servidor: todo mundo vê o mesmo cronômetro e cada lance vale uma única vez.",
          },
          {
            icon: CheckCircle2,
            title: "Tudo às claras",
            desc: "Todos os lances, descontos e entregas ficam registrados e auditáveis publicamente.",
          },
          {
            icon: ShieldCheck,
            title: "Conta protegida",
            desc: "1 conta por CPF, pagamento via PIX e proteção da sua conta contra acessos indevidos.",
          },
        ].map((card) => (
          <div key={card.title} className="card border-gradient p-6 space-y-2">
            <card.icon className="w-6 h-6 text-royal" />
            <h2 className="font-display font-bold text-lg text-ink">
              {card.title}
            </h2>
            <p className="text-sm text-muted leading-relaxed">{card.desc}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
