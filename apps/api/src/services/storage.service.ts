import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { config, isR2Configured } from "../config.js";

export type BucketKind = "public" | "private";

export interface StoredObjectInfo {
  sizeBytes: number;
  contentType: string | null;
}

/**
 * Armazenamento de objetos. A implementação real é o Cloudflare R2; os testes
 * trocam por uma versão em memória com `setObjectStorage`.
 */
export interface ObjectStorage {
  readonly configured: boolean;
  presignPut(
    bucket: BucketKind,
    key: string,
    contentType: string,
    sizeBytes: number,
    expiresSeconds: number
  ): Promise<string>;
  presignGet(bucket: BucketKind, key: string, expiresSeconds: number): Promise<string>;
  head(bucket: BucketKind, key: string): Promise<StoredObjectInfo | null>;
  /** Primeiros bytes do arquivo (assinatura real do formato). Opcional nos testes. */
  readPrefix?(bucket: BucketKind, key: string, bytes: number): Promise<Buffer>;
  /** Copia um objeto do bucket privado para o público (mesma chave). */
  copyPrivateToPublic(key: string): Promise<void>;
  /** Baixa o objeto inteiro para um arquivo local (limpeza de metadados). Opcional nos testes. */
  downloadToFile?(bucket: BucketKind, key: string, filePath: string): Promise<void>;
  /** Envia um arquivo local para o bucket; devolve o tamanho final. Opcional nos testes. */
  uploadFromFile?(bucket: BucketKind, key: string, filePath: string, contentType: string): Promise<number>;
  remove(bucket: BucketKind, key: string): Promise<void>;
  publicUrl(key: string): string;
}

export class StorageNotConfiguredError extends Error {
  constructor() {
    super(
      "Armazenamento de mídia (Cloudflare R2) não configurado. Preencha as variáveis R2_* no .env."
    );
  }
}

class R2ObjectStorage implements ObjectStorage {
  private client: S3Client | null = null;

  get configured(): boolean {
    return isR2Configured();
  }

  private s3(): S3Client {
    if (!this.configured) throw new StorageNotConfiguredError();
    if (!this.client) {
      const r = config.r2;
      this.client = new S3Client({
        region: "auto",
        endpoint: r.endpoint || `https://${r.accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: r.accessKeyId, secretAccessKey: r.secretAccessKey },
        // O SDK v3 recente adiciona checksums CRC32 às URLs pré-assinadas, o que
        // quebra uploads feitos direto pelo navegador no R2. Só quando exigido.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      });
    }
    return this.client;
  }

  private bucketName(bucket: BucketKind): string {
    return bucket === "public" ? config.r2.publicBucket : config.r2.privateBucket;
  }

  async presignPut(
    bucket: BucketKind,
    key: string,
    contentType: string,
    sizeBytes: number,
    expiresSeconds: number
  ): Promise<string> {
    const cmd = new PutObjectCommand({
      Bucket: this.bucketName(bucket),
      Key: key,
      ContentType: contentType,
      ContentLength: sizeBytes,
    });
    // Tipo e tamanho entram na assinatura: o navegador não consegue enviar
    // outro tipo de arquivo nem um arquivo maior do que o declarado.
    return getSignedUrl(this.s3(), cmd, {
      expiresIn: expiresSeconds,
      signableHeaders: new Set(["content-type", "content-length"]),
    });
  }

  async presignGet(bucket: BucketKind, key: string, expiresSeconds: number): Promise<string> {
    const cmd = new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: key });
    return getSignedUrl(this.s3(), cmd, { expiresIn: expiresSeconds });
  }

  async head(bucket: BucketKind, key: string): Promise<StoredObjectInfo | null> {
    try {
      const out = await this.s3().send(
        new HeadObjectCommand({ Bucket: this.bucketName(bucket), Key: key })
      );
      return {
        sizeBytes: Number(out.ContentLength || 0),
        contentType: out.ContentType ? String(out.ContentType) : null,
      };
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode;
      if (status === 404 || (err as { name?: string }).name === "NotFound") return null;
      throw err;
    }
  }

  async readPrefix(bucket: BucketKind, key: string, bytes: number): Promise<Buffer> {
    const out = await this.s3().send(
      new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: key, Range: `bytes=0-${bytes - 1}` })
    );
    const arr = await out.Body!.transformToByteArray();
    return Buffer.from(arr);
  }

  async copyPrivateToPublic(key: string): Promise<void> {
    await this.s3().send(
      new CopyObjectCommand({
        Bucket: config.r2.publicBucket,
        Key: key,
        CopySource: `${config.r2.privateBucket}/${encodeURIComponent(key).replace(/%2F/g, "/")}`,
      })
    );
  }

  async downloadToFile(bucket: BucketKind, key: string, filePath: string): Promise<void> {
    const out = await this.s3().send(new GetObjectCommand({ Bucket: this.bucketName(bucket), Key: key }));
    await pipeline(out.Body as Readable, fs.createWriteStream(filePath));
  }

  async uploadFromFile(bucket: BucketKind, key: string, filePath: string, contentType: string): Promise<number> {
    const size = (await fs.promises.stat(filePath)).size;
    await this.s3().send(
      new PutObjectCommand({
        Bucket: this.bucketName(bucket),
        Key: key,
        Body: fs.createReadStream(filePath),
        ContentType: contentType,
        ContentLength: size,
      })
    );
    return size;
  }

  async remove(bucket: BucketKind, key: string): Promise<void> {
    await this.s3().send(new DeleteObjectCommand({ Bucket: this.bucketName(bucket), Key: key }));
  }

  publicUrl(key: string): string {
    return `${config.r2.publicUrl}/${key}`;
  }
}

let storage: ObjectStorage = new R2ObjectStorage();

export function getObjectStorage(): ObjectStorage {
  return storage;
}

/** Só para testes. */
export function setObjectStorage(next: ObjectStorage): void {
  storage = next;
}
