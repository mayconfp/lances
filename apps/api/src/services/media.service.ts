import crypto from "node:crypto";
import type {
  CompletedUploadDto,
  MediaUploadPurpose,
  PresignedUploadDto,
} from "@lances/shared";
import type pg from "pg";
import { AppError, badRequest, conflict, forbidden, notFound } from "../core/errors.js";
import { pool } from "../db/pool.js";
import { MediaSanitizeError, sanitizeAndPublish } from "./media-sanitize.service.js";
import { type BucketKind, getObjectStorage } from "./storage.service.js";

const MB = 1024 * 1024;

interface PurposeRule {
  bucket: BucketKind;
  adminOnly: boolean;
  maxBytes: number;
  types: Record<string, string>; // content-type -> extensão
  folder: string;
  label: string;
}

const IMAGE_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};
const VIDEO_TYPES = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

export const MEDIA_RULES: Record<MediaUploadPurpose, PurposeRule> = {
  product_image: {
    bucket: "public",
    adminOnly: true,
    maxBytes: 10 * MB,
    types: IMAGE_TYPES,
    folder: "produtos",
    label: "Foto do produto",
  },
  auction_proof_video: {
    bucket: "public",
    adminOnly: true,
    maxBytes: 300 * MB,
    types: VIDEO_TYPES,
    folder: "comprovantes-envio",
    label: "Vídeo do envio",
  },
  delivery_video: {
    // Privado até o admin aprovar: só vai para o público com consentimento do cliente.
    bucket: "private",
    adminOnly: false,
    maxBytes: 300 * MB,
    types: VIDEO_TYPES,
    folder: "videos-clientes",
    label: "Vídeo de recebimento",
  },
  payout_receipt: {
    bucket: "private",
    adminOnly: true,
    maxBytes: 10 * MB,
    types: { ...IMAGE_TYPES, "application/pdf": "pdf" },
    folder: "comprovantes-saque",
    label: "Comprovante de saque",
  },
};

const PRESIGN_EXPIRES_SECONDS = 15 * 60;

/**
 * Confere a assinatura real do arquivo (magic bytes), não só o tipo declarado.
 * Impede, por exemplo, um HTML/SVG/script/ZIP renomeado para .png ou .mp4.
 */
export function fileSignatureMatches(contentType: string, head: Buffer): boolean {
  const at = (offset: number, sig: number[]) => sig.every((b, i) => head[offset + i] === b);
  const ascii = (offset: number, s: string) => head.subarray(offset, offset + s.length).toString("latin1") === s;
  switch (contentType) {
    case "image/jpeg":
      return at(0, [0xff, 0xd8, 0xff]);
    case "image/png":
      return at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/webp":
      return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/avif":
      return ascii(4, "ftyp") && /^(avif|avis|mif1|msf1)$/.test(head.subarray(8, 12).toString("latin1"));
    case "video/mp4":
    case "video/quicktime":
      // ISO-BMFF: "ftyp" no offset 4 (mp4/mov); alguns .mov antigos começam com moov/mdat/wide/free.
      return ascii(4, "ftyp") || ascii(4, "moov") || ascii(4, "mdat") || ascii(4, "wide") || ascii(4, "free");
    case "video/webm":
      return at(0, [0x1a, 0x45, 0xdf, 0xa3]);
    case "application/pdf":
      return ascii(0, "%PDF-");
    default:
      return false;
  }
}
const MAX_PENDING_PER_USER_PER_HOUR = 30;

function ensureStorage() {
  const storage = getObjectStorage();
  if (!storage.configured) {
    throw new AppError(
      503,
      "Envio de arquivos indisponível: o armazenamento (Cloudflare R2) ainda não foi configurado.",
      "STORAGE_NOT_CONFIGURED"
    );
  }
  return storage;
}

function formatMb(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

export async function createPresignedUpload(input: {
  userId: string;
  isAdmin: boolean;
  purpose: MediaUploadPurpose;
  contentType: string;
  sizeBytes: number;
  refId?: string;
}): Promise<PresignedUploadDto> {
  const rule = MEDIA_RULES[input.purpose];
  if (!rule) throw badRequest("Tipo de envio inválido");
  if (rule.adminOnly && !input.isAdmin) throw forbidden("Envio permitido apenas para o admin");

  const contentType = input.contentType.split(";")[0]!.trim().toLowerCase();
  const ext = rule.types[contentType];
  if (!ext) {
    throw badRequest(
      `${rule.label}: formato não aceito. Use ${Object.values(rule.types).join(", ").toUpperCase()}.`
    );
  }
  if (input.sizeBytes > rule.maxBytes) {
    throw badRequest(`${rule.label}: arquivo maior que ${formatMb(rule.maxBytes)}.`);
  }

  // O arquivo precisa estar ligado a algo que o usuário pode alterar.
  if (input.purpose === "delivery_video") {
    if (!input.refId) throw badRequest("Informe a entrega do vídeo");
    const ship = await pool.query(`SELECT user_id FROM shipments WHERE id = $1`, [input.refId]);
    if (ship.rowCount === 0 || String(ship.rows[0].user_id) !== input.userId) {
      throw forbidden("Entrega não encontrada para sua conta");
    }
  } else if (input.purpose === "auction_proof_video" && input.refId) {
    const a = await pool.query(`SELECT 1 FROM auctions WHERE id = $1`, [input.refId]);
    if (a.rowCount === 0) throw notFound("Disputa não encontrada");
  } else if (input.purpose === "payout_receipt" && input.refId) {
    const r = await pool.query(`SELECT 1 FROM referral_redemptions WHERE id = $1`, [input.refId]);
    if (r.rowCount === 0) throw notFound("Saque não encontrado");
  }

  const recent = await pool.query(
    `SELECT COUNT(*)::int AS cnt FROM media_uploads
     WHERE owner_user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
    [input.userId]
  );
  if (!input.isAdmin && Number(recent.rows[0]?.cnt || 0) >= MAX_PENDING_PER_USER_PER_HOUR) {
    throw new AppError(429, "Muitos envios em pouco tempo. Tente novamente mais tarde.", "RATE_LIMIT_EXCEEDED");
  }

  const storage = ensureStorage();
  const now = new Date();
  const key = [
    rule.folder,
    String(now.getUTCFullYear()),
    String(now.getUTCMonth() + 1).padStart(2, "0"),
    `${crypto.randomUUID()}.${ext}`,
  ].join("/");

  // Todo envio chega primeiro na área de espera (bucket privado). Só depois de tirar
  // GPS/modelo do aparelho o arquivo vai para o destino final (completeUpload).
  const ins = await pool.query(
    `INSERT INTO media_uploads (owner_user_id, purpose, bucket, object_key, content_type, size_bytes, ref_id)
     VALUES ($1, $2, 'private', $3, $4, $5, $6)
     RETURNING id`,
    [input.userId, input.purpose, key, contentType, input.sizeBytes, input.refId || null]
  );

  const uploadUrl = await storage.presignPut(
    "private",
    key,
    contentType,
    input.sizeBytes,
    PRESIGN_EXPIRES_SECONDS
  );

  return {
    uploadId: String(ins.rows[0].id),
    uploadUrl,
    method: "PUT",
    headers: { "Content-Type": contentType },
    expiresAt: new Date(Date.now() + PRESIGN_EXPIRES_SECONDS * 1000).toISOString(),
    maxBytes: rule.maxBytes,
  };
}

/** Confirma que o arquivo chegou ao R2 com o tipo e tamanho declarados. */
export async function completeUpload(userId: string, uploadId: string): Promise<CompletedUploadDto> {
  const res = await pool.query(`SELECT * FROM media_uploads WHERE id = $1`, [uploadId]);
  const row = res.rows[0];
  if (!row || String(row.owner_user_id) !== userId) throw notFound("Envio não encontrado");
  if (row.status === "ready") {
    return { uploadId, publicUrl: row.public_url ? String(row.public_url) : null };
  }
  if (row.status !== "pending") throw conflict("Este envio foi descartado. Envie o arquivo de novo.");

  const storage = ensureStorage();
  const bucket = String(row.bucket) as BucketKind;
  const key = String(row.object_key);
  const info = await storage.head(bucket, key);
  if (!info) throw conflict("O arquivo ainda não chegou ao armazenamento. Tente de novo.", "UPLOAD_NOT_FOUND");

  const declaredSize = Number(row.size_bytes);
  const declaredType = String(row.content_type);
  const typeMatches = !info.contentType || info.contentType.split(";")[0]!.trim().toLowerCase() === declaredType;
  let signatureOk = true;
  if (typeMatches && info.sizeBytes > 0 && storage.readPrefix) {
    const head = await storage.readPrefix(bucket, key, 32).catch(() => Buffer.alloc(0));
    signatureOk = fileSignatureMatches(declaredType, head);
  }
  if (info.sizeBytes <= 0 || info.sizeBytes > declaredSize || !typeMatches || !signatureOk) {
    await storage.remove(bucket, key).catch(() => undefined);
    await pool.query(`UPDATE media_uploads SET status = 'deleted' WHERE id = $1`, [uploadId]);
    throw badRequest("O arquivo recebido não confere com o que foi declarado. Envie novamente.");
  }

  // Tira GPS, modelo do aparelho e data do arquivo e só então grava no destino final.
  const rule = MEDIA_RULES[String(row.purpose) as MediaUploadPurpose];
  const finalBucket: BucketKind = rule ? rule.bucket : bucket;
  let finalSize = info.sizeBytes;
  if (bucket === "private") {
    try {
      const out = await sanitizeAndPublish(storage, key, finalBucket, declaredType);
      if (out.sizeBytes !== null) finalSize = out.sizeBytes;
    } catch (err) {
      console.error(`[midia] não foi possível limpar o envio ${uploadId}:`, err);
      await storage.remove("private", key).catch(() => undefined);
      await pool.query(`UPDATE media_uploads SET status = 'deleted' WHERE id = $1`, [uploadId]);
      if (err instanceof MediaSanitizeError) {
        throw badRequest("Não conseguimos processar este arquivo. Tente enviar outro (foto ou vídeo do celular).");
      }
      throw err;
    }
  }

  const publicUrl = finalBucket === "public" ? storage.publicUrl(key) : null;
  await pool.query(
    `UPDATE media_uploads
     SET status = 'ready', completed_at = NOW(), size_bytes = $2, public_url = $3, bucket = $4
     WHERE id = $1 AND status = 'pending'`,
    [uploadId, finalSize, publicUrl, finalBucket]
  );
  return { uploadId, publicUrl };
}

export interface ReadyUpload {
  id: string;
  bucket: BucketKind;
  objectKey: string;
  publicUrl: string | null;
  refId: string | null;
}

/** Envio concluído, do propósito esperado e (se informado) do dono esperado. */
export async function getReadyUpload(
  runner: Pick<pg.Pool, "query"> | pg.PoolClient,
  uploadId: string,
  purpose: MediaUploadPurpose,
  ownerUserId?: string
): Promise<ReadyUpload> {
  const res = await runner.query(
    `SELECT id, bucket, object_key, public_url, ref_id, owner_user_id, purpose, status
     FROM media_uploads WHERE id = $1`,
    [uploadId]
  );
  const row = res.rows[0];
  if (!row || (ownerUserId && String(row.owner_user_id) !== ownerUserId)) {
    throw notFound("Arquivo não encontrado");
  }
  if (row.purpose !== purpose) throw badRequest("Arquivo enviado para outra finalidade");
  if (row.status !== "ready") throw conflict("Envio do arquivo ainda não foi concluído");
  return {
    id: String(row.id),
    bucket: String(row.bucket) as BucketKind,
    objectKey: String(row.object_key),
    publicUrl: row.public_url ? String(row.public_url) : null,
    refId: row.ref_id ? String(row.ref_id) : null,
  };
}

/** URL temporária para ver um arquivo privado (admin ou dono). */
export async function signedViewUrl(uploadId: string, expiresSeconds = 3600): Promise<string | null> {
  const storage = getObjectStorage();
  if (!storage.configured) return null;
  const res = await pool.query(
    `SELECT bucket, object_key, public_url, status FROM media_uploads WHERE id = $1`,
    [uploadId]
  );
  const row = res.rows[0];
  if (!row || row.status !== "ready") return null;
  if (row.public_url) return String(row.public_url);
  return storage.presignGet(String(row.bucket) as BucketKind, String(row.object_key), expiresSeconds);
}

/** Publica um arquivo privado (ex.: vídeo de cliente aprovado com consentimento). */
export async function publishPrivateUpload(uploadId: string): Promise<string> {
  const storage = ensureStorage();
  const res = await pool.query(`SELECT * FROM media_uploads WHERE id = $1`, [uploadId]);
  const row = res.rows[0];
  if (!row || row.status !== "ready") throw notFound("Arquivo não encontrado");
  if (row.public_url) return String(row.public_url);
  const key = String(row.object_key);
  await storage.copyPrivateToPublic(key);
  const publicUrl = storage.publicUrl(key);
  await pool.query(`UPDATE media_uploads SET public_url = $2 WHERE id = $1`, [uploadId, publicUrl]);
  return publicUrl;
}

/** Desfaz a publicação (ex.: vídeo aprovado e depois recusado): apaga a cópia pública. */
export async function unpublishUpload(uploadId: string): Promise<void> {
  const res = await pool.query(
    `SELECT bucket, object_key, public_url FROM media_uploads WHERE id = $1`,
    [uploadId]
  );
  const row = res.rows[0];
  if (!row?.public_url || row.bucket !== "private") return;
  await ensureStorage().remove("public", String(row.object_key));
  await pool.query(`UPDATE media_uploads SET public_url = NULL WHERE id = $1`, [uploadId]);
}

/** Envios iniciados e nunca concluídos (24 h): apaga o objeto se ele chegou. */
export async function cleanupStaleUploads(limit = 100): Promise<number> {
  const storage = getObjectStorage();
  const res = await pool.query(
    `SELECT id, bucket, object_key FROM media_uploads
     WHERE status = 'pending' AND created_at < NOW() - INTERVAL '24 hours'
     ORDER BY created_at
     LIMIT $1`,
    [limit]
  );
  for (const row of res.rows) {
    if (storage.configured) {
      await storage
        .remove(String(row.bucket) as BucketKind, String(row.object_key))
        .catch((err) => console.error("[media] falha ao apagar envio abandonado:", err));
    }
    await pool.query(`UPDATE media_uploads SET status = 'deleted' WHERE id = $1`, [row.id]);
  }
  return res.rowCount || 0;
}
