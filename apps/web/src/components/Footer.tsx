import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { BrandMark, BrandName } from "./BrandMark";
import { CompanyLine } from "./CompanyLine";

export function Footer() {
  return (
    <footer className="bg-midnight text-white/80 mt-16 border-t border-white/10">
      <div className="max-w-6xl mx-auto px-4 py-12 grid grid-cols-1 md:grid-cols-4 gap-8">
        <div className="md:col-span-2">
          <div className="flex items-center gap-2.5 mb-3">
            <BrandMark size={30} inverted />
            <BrandName inverted />
          </div>
          <p className="text-sm text-white/65 leading-relaxed max-w-md">
            Disputas ao vivo de produtos novos e lacrados, com nota fiscal,
            pagamento via PIX e envio comprovado.
          </p>
        </div>

        <div>
          <h4 className="font-display font-bold text-white text-xs uppercase tracking-widest mb-3">
            Plataforma
          </h4>
          <ul className="space-y-2 text-xs">
            <li><Link href="/leiloes" className="hover:text-white transition">Disputas ao vivo</Link></li>
            <li><Link href="/fichas" className="hover:text-white transition">Pacotes de lances</Link></li>
            <li><Link href="/loja-recompra" className="hover:text-white transition">Loja de Recompra</Link></li>
            <li><Link href="/vencedores" className="hover:text-white transition">Mural de vencedores</Link></li>
            <li><Link href="/afiliado" className="hover:text-white transition">Portal de afiliados</Link></li>
          </ul>
        </div>

        <div>
          <h4 className="font-display font-bold text-white text-xs uppercase tracking-widest mb-3">
            Segurança & Legal
          </h4>
          <div className="space-y-2 text-xs text-white/70">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>1 conta por CPF verificada</span>
            </div>
            <ul className="pt-2 space-y-1.5">
              <li><Link href="/bem-vindo" className="hover:text-white transition">Como funciona</Link></li>
              <li><Link href="/termos" className="hover:text-white transition">Termos de uso</Link></li>
              <li><Link href="/privacidade" className="hover:text-white transition">Privacidade (LGPD)</Link></li>
            </ul>
          </div>
        </div>
      </div>
      <div className="border-t border-white/10">
        <div className="max-w-6xl mx-auto px-4 py-5 space-y-2 text-center text-[11px] text-white/50 leading-relaxed">
          <p>
            Cada lance custa R$ 1,00 em créditos de lances. O valor do arremate e a taxa de entrega são pagos à parte e não
            incluem os lances usados na disputa.
          </p>
          <p className="font-semibold text-white/65">
            Proibido para menores de 18 anos. Participe com responsabilidade.
          </p>
          <CompanyLine />
          <p>© {new Date().getFullYear()} Lance Pro. Todos os direitos reservados.</p>
        </div>
      </div>
      {/* Armadilha para robôs: invisível para pessoas e leitores de tela, proibida no robots.txt.
          Quem acessa é robô que ignora as regras e fica bloqueado 24h (nginx + fail2ban).
          <a> simples de propósito: o <Link> do Next pré-carregaria o endereço. */}
      <a href="/arquivo-interno" rel="nofollow" tabIndex={-1} aria-hidden="true" hidden>
        arquivo
      </a>
    </footer>
  );
}
