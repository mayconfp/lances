export default function TermsPage() {
  return (
    <article className="py-10 max-w-3xl mx-auto space-y-6">
      <h1 className="font-display font-bold text-3xl text-ink">
        Termos de Uso — Lance Pro
      </h1>
      <div className="card p-6 space-y-4 text-sm text-muted leading-relaxed">
        <p>
          <strong className="text-ink">1. Elegibilidade:</strong> participação
          permitida apenas para maiores de 18 anos com CPF válido. É permitida{" "}
          <strong>1 única conta por CPF</strong>.
        </p>
        <p>
          <strong className="text-ink">2. Mecânica das disputas:</strong> cada
          lance consome 1 ficha, incrementa o valor do produto em R$ 0,01 e
          reinicia o cronômetro para 15 segundos (com janela de conferência de 3
          segundos no servidor). O valor do arremate é pago à parte via PIX, junto com uma taxa fixa
          informada na tela de pagamento.
        </p>
        <p>
          <strong className="text-ink">2.1 Como receber o arremate:</strong> antes de pagar, o ganhador
          escolhe entre <strong>receber o produto</strong> no endereço cadastrado ou{" "}
          <strong>receber o valor em dinheiro</strong>. O valor em dinheiro é o preço de loja do produto
          menos a taxa percentual mostrada na tela de escolha, enviado por PIX para uma chave do próprio CPF
          do ganhador, depois da confirmação do pagamento do arremate e da conferência da nossa equipe. Nos
          dois casos o ganhador paga o arremate e a taxa fixa.
        </p>
        <p>
          <strong className="text-ink">3. Loja de Recompra:</strong> quando
          uma disputa encerra sem vencedor, cada 10 lances pagos utilizados
          nela geram 1 ponto de recompra, resgatável por pacotes bônus ou
          produtos com estoque ativo. Disputas arrematadas por um participante
          não geram pontos, lances ou reembolso aos demais.
        </p>
      </div>
    </article>
  );
}
