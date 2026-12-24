export default function PrivacyPage() {
  return (
    <article className="py-10 max-w-3xl mx-auto space-y-6">
      <h1 className="font-display font-bold text-3xl text-ink">
        Política de Privacidade (LGPD) — Lance Pro
      </h1>
      <div className="card p-6 space-y-4 text-sm text-muted leading-relaxed">
        <p>
          <strong className="text-ink">1. Dados coletados:</strong> nome,
          e-mail, telefone, CPF (exclusivo para antifraude e validação PIX) e
          endereço de entrega quando aplicável.
        </p>
        <p>
          <strong className="text-ink">2. Segurança:</strong> sua senha é
          armazenada de forma criptografada, sua sessão é protegida e seus dados
          pessoais nunca são expostos publicamente.
        </p>
        <p>
          <strong className="text-ink">3. Seus direitos:</strong> você pode
          definir limites mensais de recarga ou pausar sua conta em{" "}
          <em>Minha Conta → Participação responsável</em>, além de solicitar
          atendimento pelo botão <em>Ajuda</em>.
        </p>
      </div>
    </article>
  );
}
