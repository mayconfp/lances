import type pg from "pg";
import { config } from "../config.js";
import {
  clearAllTimerGuardState,
  resetExpiredUnfundedAuctions,
  runAuctionTimerGuardTick,
} from "../services/auction-timer.service.js";
import { cleanupStaleUploads } from "../services/media.service.js";
import { runIntegrityChecks } from "../services/integrity.service.js";
import { fillLiveSlotsFromQueue } from "../services/auction-queue.service.js";
import { settlePendingRevshare } from "../services/revshare.service.js";
import {
  expireUnpaidAuctionWins,
  reconcileOpenCharges,
  releaseReferralRewardPoints,
} from "../services/payment.service.js";

/**
 * Rotina periódica de higiene (padrão seatify-events _periodic_cleanup_task):
 * - Expira cobranças PIX pendentes vencidas
 * - Libera comissões de indicação/afiliados após os 7 dias de retenção (CDC)
 * - Aplica novos limites mensais cuja quarentena de 7 dias já venceu
 * - Remove sessões expiradas e registros de idempotência antigos (>7 dias)
 */
/**
 * Saque pago manualmente (padrão): um pedido que ficou "enviando" sem resposta do gateway
 * (versão antiga, envio automático) volta para "pendente" com aviso, para não prender o saldo.
 * Com o envio automático ligado não mexe (o envio pode estar em andamento).
 */
export async function resetStuckGatewayPayouts(db: Pick<pg.Pool, "query">): Promise<number> {
  if (config.payoutViaGateway) return 0;
  const r = await db.query(
    `UPDATE referral_redemptions
     SET status = 'pending',
         med_verified = FALSE,
         failure_reason = 'Envio automático pelo gateway não foi confirmado. Antes de pagar pelo banco, confira no painel da Veno se este PIX já saiu.'
     WHERE status = 'processing' AND external_id IS NULL AND mode = 'pix'`
  );
  return r.rowCount ?? 0;
}

export async function runPeriodicCleanup(db: pg.Pool): Promise<void> {
  await db.query(
    `UPDATE payments
     SET status = 'expired'
     WHERE status = 'pending' AND expires_at < NOW()`
  );

  await db.query(
    `UPDATE referral_commissions
     SET status = 'available'
     WHERE status = 'holding' AND releases_at <= NOW()`
  );

  await db.query(
    `UPDATE users
     SET monthly_limit_cents = pending_limit_cents,
         pending_limit_cents = NULL,
         pending_limit_effective_at = NULL
     WHERE pending_limit_effective_at IS NOT NULL
       AND pending_limit_effective_at <= NOW()`
  );

  await db.query(`DELETE FROM sessions WHERE expires_at < NOW()`);

  await db.query(
    `DELETE FROM idempotency_records WHERE created_at < NOW() - INTERVAL '7 days'`
  );

  await resetStuckGatewayPayouts(db);

  // Pontos do Indique e Ganhe que passaram do prazo de MED.
  await releaseReferralRewardPoints().catch((err) => console.error("[referral] liberação de pontos:", err));
  // Arremates não pagos no prazo do painel: cancela e devolve a unidade ao estoque.
  await expireUnpaidAuctionWins().catch((err) => console.error("[arremate] prazo de pagamento:", err));

  // Revshare de afiliados: apura indicados que zeraram o saldo de lances.
  await settlePendingRevshare().catch((err) => console.error("[revshare] tick error:", err));

  // Uploads iniciados e nunca concluídos (24 h).
  await cleanupStaleUploads().catch((err) => console.error("[media] cleanup error:", err));
}

export function startPeriodicCleanupTask(db: pg.Pool): () => void {
  // Run once on startup, then every 60 seconds
  runPeriodicCleanup(db).catch((err) =>
    console.error("[cleanup] initial error:", err)
  );
  const timer = setInterval(() => {
    runPeriodicCleanup(db).catch((err) =>
      console.error("[cleanup] tick error:", err)
    );
  }, 60_000);

  // Conciliação de cobranças reais em aberto (webhook perdido ou ambiente
  // local sem URL pública): consulta o status no provedor a cada 20s.
  let reconciling = false;
  const reconcileTimer = setInterval(() => {
    if (reconciling) return;
    reconciling = true;
    reconcileOpenCharges()
      .catch((err) => console.error("[reconcile] tick error:", err))
      .finally(() => {
        reconciling = false;
      });
  }, 20_000);

  let timerGuardRunning = false;
  const timerGuardInterval = setInterval(() => {
    if (timerGuardRunning) return;
    timerGuardRunning = true;
    Promise.all([runAuctionTimerGuardTick(), resetExpiredUnfundedAuctions()])
      .catch((err) => console.error("[timer-guard] tick error:", err))
      .finally(() => {
        timerGuardRunning = false;
      });
  }, 1_000);

  // Conferência automática do dinheiro (arremate abaixo da meta por MED tardio, PIX pago sem
  // cadastro, arremate pago com entrega cancelada...): a cada 10 min, avisando 1x cada problema.
  let integrityRunning = false;
  const runIntegrity = () => {
    if (integrityRunning) return;
    integrityRunning = true;
    runIntegrityChecks()
      .catch((err) => console.error("[conferência] erro:", err))
      .finally(() => {
        integrityRunning = false;
      });
  };
  const integrityFirst = setTimeout(runIntegrity, 60_000);
  const integrityInterval = setInterval(runIntegrity, 10 * 60_000);

  // Fila automática: coloca no ar a próxima disputa sempre que houver vaga.
  let queueRunning = false;
  const queueInterval = setInterval(() => {
    if (queueRunning) return;
    queueRunning = true;
    fillLiveSlotsFromQueue()
      .catch((err) => console.error("[queue] tick error:", err))
      .finally(() => {
        queueRunning = false;
      });
  }, 3_000);

  return () => {
    clearTimeout(integrityFirst);
    clearInterval(integrityInterval);
    clearInterval(queueInterval);
    clearInterval(timer);
    clearInterval(reconcileTimer);
    clearInterval(timerGuardInterval);
    clearAllTimerGuardState();
  };
}
