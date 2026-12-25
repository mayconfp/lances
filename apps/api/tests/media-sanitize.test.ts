import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { sanitizeAndPublish } from "../src/services/media-sanitize.service.js";
import type { BucketKind, ObjectStorage } from "../src/services/storage.service.js";

/** Armazenamento em pasta local, com download/upload de verdade. */
function folderStorage(root: string): ObjectStorage & { file(b: BucketKind, k: string): string } {
  const file = (b: BucketKind, k: string) => path.join(root, b, k.replace(/\//g, "_"));
  fs.mkdirSync(path.join(root, "private"), { recursive: true });
  fs.mkdirSync(path.join(root, "public"), { recursive: true });
  return {
    configured: true,
    file,
    async presignPut() { return ""; },
    async presignGet() { return ""; },
    async head(b, k) { return fs.existsSync(file(b, k)) ? { sizeBytes: fs.statSync(file(b, k)).size, contentType: null } : null; },
    async copyPrivateToPublic(k) { fs.copyFileSync(file("private", k), file("public", k)); },
    async remove(b, k) { fs.rmSync(file(b, k), { force: true }); },
    publicUrl: (k) => `https://midia.test/${k}`,
    async downloadToFile(b, k, p) { fs.copyFileSync(file(b, k), p); },
    async uploadFromFile(b, k, p) { fs.copyFileSync(p, file(b, k)); return fs.statSync(p).size; },
  };
}

describe("fotos perdem GPS, aparelho e data antes de ir para o público", () => {
  it("JPEG com GPS e modelo do celular chega limpo no bucket público e some da área de espera", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "san-test-"));
    try {
      const storage = folderStorage(root);
      const key = "produtos/2026/12/teste.jpg";
      await sharp({ create: { width: 64, height: 48, channels: 3, background: "#c33" } })
        .jpeg()
        .withExif({
          IFD0: { Make: "Apple", Model: "iPhone 15 Pro", Software: "Celular do dono" },
          IFD3: { GPSLatitudeRef: "S", GPSLatitude: "23/1 33/1 0/1", GPSLongitudeRef: "W", GPSLongitude: "46/1 38/1 0/1" },
        })
        .toFile(storage.file("private", key));
      const before = await sharp(storage.file("private", key)).metadata();
      expect(before.exif).toBeTruthy();
      expect(before.exif!.toString("latin1")).toContain("iPhone 15 Pro");

      const out = await sanitizeAndPublish(storage, key, "public", "image/jpeg");

      expect(fs.existsSync(storage.file("private", key))).toBe(false);
      const after = await sharp(storage.file("public", key)).metadata();
      expect(after.exif).toBeUndefined();
      expect(after.xmp).toBeUndefined();
      expect(after.iptc).toBeUndefined();
      expect(after.width).toBe(64);
      expect(out.sizeBytes).toBe(fs.statSync(storage.file("public", key)).size);
      expect(fs.readFileSync(storage.file("public", key)).toString("latin1")).not.toContain("iPhone");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("comprovante privado (PDF) continua privado e igual", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "san-test-"));
    try {
      const storage = folderStorage(root);
      const key = "comprovantes-saque/x.pdf";
      fs.writeFileSync(storage.file("private", key), "%PDF-1.4 teste");
      await sanitizeAndPublish(storage, key, "private", "application/pdf");
      expect(fs.readFileSync(storage.file("private", key), "latin1")).toBe("%PDF-1.4 teste");
      expect(fs.existsSync(storage.file("public", key))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
