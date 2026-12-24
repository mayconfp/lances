import type { CompletedUploadDto, MediaUploadPurpose, PresignedUploadDto } from "@lances/shared";
import { apiFetch } from "./api";

/**
 * Envia um arquivo direto para o Cloudflare R2 (sem passar pela VPS):
 * pede a URL pré-assinada à API, faz o PUT com progresso e confirma o envio.
 */
export async function uploadMedia(
  file: File,
  purpose: MediaUploadPurpose,
  opts: { refId?: string; onProgress?: (pct: number) => void } = {}
): Promise<CompletedUploadDto> {
  const presigned = await apiFetch<PresignedUploadDto>("/api/uploads/presign", {
    method: "POST",
    body: JSON.stringify({
      purpose,
      contentType: file.type || "application/octet-stream",
      sizeBytes: file.size,
      ...(opts.refId ? { refId: opts.refId } : {}),
    }),
  });

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(presigned.method, presigned.uploadUrl);
    for (const [k, v] of Object.entries(presigned.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Falha no envio do arquivo (HTTP ${xhr.status})`));
    xhr.onerror = () =>
      reject(new Error("Falha de rede no envio. Verifique a conexão (ou o CORS do bucket R2)."));
    xhr.send(file);
  });

  return apiFetch<CompletedUploadDto>(`/api/uploads/${presigned.uploadId}/complete`, {
    method: "POST",
  });
}

export const MEDIA_ACCEPT = {
  image: "image/jpeg,image/png,image/webp,image/avif",
  video: "video/mp4,video/quicktime,video/webm",
  receipt: "image/jpeg,image/png,image/webp,application/pdf",
} as const;
