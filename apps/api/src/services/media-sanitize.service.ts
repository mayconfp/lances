import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { config } from "../config.js";
import type { BucketKind, ObjectStorage } from "./storage.service.js";

const run = promisify(execFile);

/**
 * Tira de fotos e vídeos tudo que não é a imagem: GPS, modelo do celular, data/hora,
 * nome do programa usado. Foto vira uma cópia limpa (sharp, já girada certo); vídeo é
 * remontado pelo ffmpeg sem metadados e sem trilhas extras (GPS de câmera), SEM recomprimir.
 * PDF segue como veio (comprovante bancário, só o admin vê).
 */
export class MediaSanitizeError extends Error {}

async function sanitizeImage(input: string, output: string, contentType: string): Promise<void> {
  const img = sharp(input, { animated: contentType === "image/webp", limitInputPixels: 80_000_000 }).rotate();
  switch (contentType) {
    case "image/jpeg":
      await img.jpeg({ quality: 90, mozjpeg: true }).toFile(output);
      return;
    case "image/png":
      await img.png().toFile(output);
      return;
    case "image/webp":
      await img.webp({ quality: 90 }).toFile(output);
      return;
    case "image/avif":
      await img.avif({ quality: 70 }).toFile(output);
      return;
    default:
      throw new MediaSanitizeError(`tipo de imagem sem limpeza: ${contentType}`);
  }
}

let ffmpegChecked: boolean | null = null;
async function hasFfmpeg(): Promise<boolean> {
  if (ffmpegChecked !== null) return ffmpegChecked;
  try {
    await run("ffmpeg", ["-version"], { timeout: 10_000 });
    ffmpegChecked = true;
  } catch {
    ffmpegChecked = false;
  }
  return ffmpegChecked;
}

async function sanitizeVideo(input: string, output: string, contentType: string): Promise<boolean> {
  if (!(await hasFfmpeg())) {
    // Em produção, vídeo sem limpeza não é publicado. Em desenvolvimento só avisa.
    if (config.nodeEnv === "production") {
      throw new MediaSanitizeError("ffmpeg não instalado no servidor");
    }
    console.warn("[midia] ffmpeg não encontrado: vídeo NÃO teve os metadados removidos (só em desenvolvimento)");
    return false;
  }
  const format = contentType === "video/webm" ? "webm" : contentType === "video/quicktime" ? "mov" : "mp4";
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-i", input,
    // Só a primeira imagem e o som: trilhas de dados (GPS de câmera, legendas) ficam de fora.
    "-map", "0:v:0", "-map", "0:a?",
    "-map_metadata", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1", "-map_chapters", "-1",
    "-c", "copy",
    "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
  ];
  if (format !== "webm") args.push("-movflags", "+faststart");
  args.push("-f", format, output);
  try {
    await run("ffmpeg", args, { timeout: 180_000, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    throw new MediaSanitizeError(`ffmpeg falhou: ${String((err as Error).message).slice(0, 300)}`);
  }
  return true;
}

/**
 * Pega o arquivo que o navegador mandou para a área de espera (bucket privado), limpa e
 * grava no destino final. Devolve o tamanho final. A cópia de espera é apagada.
 */
export async function sanitizeAndPublish(
  storage: ObjectStorage,
  stagingKey: string,
  finalBucket: BucketKind,
  contentType: string
): Promise<{ sizeBytes: number | null }> {
  // Armazenamento de teste (sem download/upload): só move para o destino.
  if (!storage.downloadToFile || !storage.uploadFromFile) {
    if (finalBucket === "public") {
      await storage.copyPrivateToPublic(stagingKey);
      await storage.remove("private", stagingKey);
    }
    return { sizeBytes: null };
  }

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "lances-midia-"));
  const id = crypto.randomUUID();
  const input = path.join(dir, `${id}-in`);
  const output = path.join(dir, `${id}-out`);
  try {
    await storage.downloadToFile("private", stagingKey, input);
    let cleaned = true;
    if (contentType.startsWith("image/")) {
      await sanitizeImage(input, output, contentType);
    } else if (contentType.startsWith("video/")) {
      cleaned = await sanitizeVideo(input, output, contentType);
    } else {
      cleaned = false; // PDF
    }
    const size = await storage.uploadFromFile(finalBucket, stagingKey, cleaned ? output : input, contentType);
    if (finalBucket !== "private") await storage.remove("private", stagingKey).catch(() => undefined);
    return { sizeBytes: size };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
