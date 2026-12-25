import { presignUploadSchema } from "@lances/shared";
import { Router } from "express";
import type { SlidingWindowRateLimiter } from "../core/rate-limit.js";
import { createRateLimitMiddleware } from "../core/rate-limit.js";
import { badRequest } from "../core/errors.js";
import { isVerifiedAdmin, requireAuth } from "../middleware/auth.js";
import { completeUpload, createPresignedUpload } from "../services/media.service.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Upload direto para o Cloudflare R2:
 *   1. POST /api/uploads/presign   → URL pré-assinada (15 min) com tipo e tamanho travados
 *   2. PUT <uploadUrl>             → o navegador envia o arquivo direto ao R2 (sem passar pela VPS)
 *   3. POST /api/uploads/:id/complete → a API confere o arquivo no R2 e libera o uso
 */
export function createUploadRouter(limiter: SlidingWindowRateLimiter) {
  const router = Router();
  router.use(requireAuth);

  const presignLimiter = createRateLimitMiddleware(limiter, {
    bucket: "upload-presign",
    limit: 60,
    windowMs: 10 * 60 * 1000,
  });

  router.post("/presign", presignLimiter, async (req, res) => {
    const parsed = presignUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Dados inválidos" });
      return;
    }
    const out = await createPresignedUpload({
      userId: req.user!.id,
      isAdmin: isVerifiedAdmin(req.user),
      ...parsed.data,
    });
    res.status(201).json(out);
  });

  router.post("/:id/complete", async (req, res) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) throw badRequest("Envio inválido");
    res.json(await completeUpload(req.user!.id, id));
  });

  return router;
}
