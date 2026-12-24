"use client";

import { formatBrlFromCents, type ProductDto } from "@lances/shared";
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, Pencil, Plus, Star, Trash2, X } from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { MEDIA_ACCEPT, uploadMedia } from "@/lib/upload";
import { ModalPortal } from "./ModalPortal";

interface AdminProductsTabProps {
  products: ProductDto[];
  onRefresh: () => void;
}

export function AdminProductsTab({
  products,
  onRefresh,
}: AdminProductsTabProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleDelete = async (p: ProductDto) => {
    if (
      !confirm(
        `Excluir o produto "${p.name}"?\n\n` +
          "Se ele nunca foi para uma disputa, é apagado de vez. Se já teve disputas ou entregas, " +
          "ele sai do painel e do site, mas o histórico de quem disputou e recebeu continua guardado."
      )
    )
      return;
    setDeletingId(p.id);
    try {
      const r = await apiFetch<{ mode: "deleted" | "archived" }>(`/api/admin/products/${p.id}`, {
        method: "DELETE",
      });
      if (r.mode === "archived") {
        alert("Produto removido do painel e do site. O histórico de disputas dele foi mantido.");
      }
      onRefresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Erro ao excluir produto");
    } finally {
      setDeletingId(null);
    }
  };
  /** null = cadastrando um novo produto; id = editando um existente. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [imagesText, setImagesText] = useState("");
  const [retailReais, setRetailReais] = useState("");
  const [costReais, setCostReais] = useState("");
  const [stock, setStock] = useState("1");
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);

  // Fotos reais: vão direto para o R2 e a URL pública entra na lista de imagens.
  const handlePhotos = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;
    setError(null);
    try {
      const urls: string[] = [];
      for (const [i, file] of files.entries()) {
        const done = await uploadMedia(file, "product_image", {
          onProgress: (pct) => setUploadPct(Math.round(((i + pct / 100) / files.length) * 100)),
        });
        if (done.publicUrl) urls.push(done.publicUrl);
      }
      setImagesText((prev) => [prev.trim(), ...urls].filter(Boolean).join("\n"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao enviar foto");
    } finally {
      setUploadPct(null);
    }
  };

  const imageList = imagesText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const setImageList = (list: string[]) => setImagesText(list.join("\n"));

  const moveImage = (from: number, to: number) => {
    if (to < 0 || to >= imageList.length) return;
    const next = [...imageList];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    setImageList(next);
  };

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setDescription("");
    setImagesText("");
    setRetailReais("");
    setCostReais("");
    setStock("1");
    setAlwaysOn(false);
    setError(null);
  };

  const openCreate = () => {
    resetForm();
    setModalOpen(true);
  };

  const openEdit = (p: ProductDto) => {
    setEditingId(p.id);
    setName(p.name);
    setDescription(p.description || "");
    setImagesText(p.images.join("\n"));
    setRetailReais((p.retailPriceCents / 100).toFixed(2));
    setCostReais(((p.costCents || 0) / 100).toFixed(2));
    setStock(String(p.stock));
    setAlwaysOn(Boolean(p.alwaysOn));
    setError(null);
    setModalOpen(true);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const images = imagesText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      const retailPriceCents = Math.round(
        Number(retailReais.replace(",", ".")) * 100
      );
      const costCents = Math.round(
        Number((costReais || "0").replace(",", ".")) * 100
      );
      if (images.length > 10) throw new Error("No máximo 10 imagens por produto");
      const fields = {
        name,
        description,
        images,
        retailPriceCents,
        costCents,
        stock: Number(stock) || 0,
        alwaysOn,
      };
      if (editingId) {
        await apiFetch(`/api/admin/products/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify(fields),
        });
      } else {
        await apiFetch("/api/admin/products", {
          method: "POST",
          body: JSON.stringify({ ...fields, active: true }),
        });
      }
      setModalOpen(false);
      resetForm();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar produto");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-display font-bold text-xl text-ink">
            Catálogo de produtos ({products.length})
          </h2>
          <p className="text-xs text-muted">
            Envie fotos do computador ou cole links de imagem. A primeira foto é a capa.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="btn-primary text-sm !py-2.5"
        >
          <Plus className="w-4 h-4" />
          Novo produto
        </button>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-ice text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-4 py-3 font-bold">Produto</th>
              <th className="px-4 py-3 font-bold">Valor de loja</th>
              <th className="px-4 py-3 font-bold">Vocês pagaram</th>
              <th className="px-4 py-3 font-bold">Estoque</th>
              <th className="px-4 py-3 font-bold">Fixo</th>
              <th className="px-4 py-3 font-bold" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {products.map((p) => (
              <tr key={p.id}>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <img
                      src={p.images[0] || "/products/iphone-17-pro-max.svg"}
                      alt={p.name}
                      className="w-11 h-11 rounded-lg bg-ice p-1 object-contain shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-bold text-ink truncate max-w-xs">
                        {p.name}
                      </p>
                      <p className="text-xs text-muted truncate max-w-xs">
                        {p.slug}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3 font-bold tabular-nums">
                  {formatBrlFromCents(p.retailPriceCents)}
                </td>
                <td className="px-4 py-3 text-muted tabular-nums">
                  {formatBrlFromCents(p.costCents || 0)}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold ${
                      p.stock > 0
                        ? "bg-success-50 text-success"
                        : "bg-ice text-muted"
                    }`}
                  >
                    {p.stock} un.
                  </span>
                </td>
                <td className="px-4 py-3 text-xs font-semibold">
                  {p.alwaysOn ? "Sim" : "Não"}
                </td>
                <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                  <button
                    type="button"
                    onClick={() => openEdit(p)}
                    className="btn-secondary !py-1.5 !px-3 text-xs"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Editar
                  </button>
                  <button
                    type="button"
                    disabled={deletingId === p.id}
                    onClick={() => handleDelete(p)}
                    className="inline-flex items-center gap-1 rounded-lg bg-danger-50 text-danger px-2.5 py-1.5 text-xs font-bold hover:bg-danger/20 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Excluir
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modalOpen && (
        <ModalPortal onClose={() => setModalOpen(false)}>
          <form
            onSubmit={handleCreate}
            className="bg-surface rounded-3xl border border-line shadow-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden"
          >
            <div className="bg-midnight text-white px-6 py-4 flex items-center justify-between shrink-0">
              <h3 className="font-display font-bold text-base">
                {editingId ? "Editar produto" : "+ Novo produto"}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Fechar"
                className="h-8 w-8 rounded-full hover:bg-white/15 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto flex-1 min-h-0">
              <div className="space-y-1">
                <label className="text-xs font-bold text-ink">Nome</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex.: Climatizador de Ar Oster 4 em 1"
                  className="input-field"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-ink">Descrição</label>
                <textarea
                  required
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Produto novo, lacrado, com nota fiscal."
                  className="input-field"
                />
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-ink">
                    Imagens (um link por linha)
                  </label>
                  <label className="btn-secondary !py-1 !px-2.5 text-[11px] cursor-pointer">
                    {uploadPct !== null ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" /> {uploadPct}%
                      </>
                    ) : (
                      <>
                        <ImagePlus className="w-3.5 h-3.5" /> Enviar fotos reais
                      </>
                    )}
                    <input
                      type="file"
                      accept={MEDIA_ACCEPT.image}
                      multiple
                      disabled={uploadPct !== null}
                      onChange={handlePhotos}
                      className="hidden"
                    />
                  </label>
                </div>
                {imageList.length > 0 && (
                  <div className="grid grid-cols-4 gap-2 py-1">
                    {imageList.map((url, i) => (
                      <div key={`${url}-${i}`} className="relative rounded-xl border border-line bg-ice p-1.5">
                        <img src={url} alt="" className="w-full aspect-square object-contain" />
                        {i === 0 && (
                          <span className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded bg-midnight text-white px-1 text-[9px] font-bold">
                            <Star className="w-2.5 h-2.5" /> Capa
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => setImageList(imageList.filter((_, j) => j !== i))}
                          className="absolute top-1 right-1 h-5 w-5 rounded-full bg-danger text-white flex items-center justify-center cursor-pointer"
                          aria-label="Remover foto"
                        >
                          <X className="w-3 h-3" />
                        </button>
                        <div className="flex justify-between mt-1">
                          <button
                            type="button"
                            onClick={() => moveImage(i, i - 1)}
                            disabled={i === 0}
                            className="h-5 w-5 rounded bg-surface border border-line flex items-center justify-center disabled:opacity-30 cursor-pointer"
                            aria-label="Mover para a esquerda"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveImage(i, i + 1)}
                            disabled={i === imageList.length - 1}
                            className="h-5 w-5 rounded bg-surface border border-line flex items-center justify-center disabled:opacity-30 cursor-pointer"
                            aria-label="Mover para a direita"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <textarea
                  required
                  rows={3}
                  value={imagesText}
                  onChange={(e) => setImagesText(e.target.value)}
                  placeholder={"https://m.media-amazon.com/images/I/...\n/products/iphone-17-pro-max.svg"}
                  className="input-field !font-mono !text-xs"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-ink">
                    Preço de loja (R$)
                  </label>
                  <input
                    type="text"
                    required
                    value={retailReais}
                    onChange={(e) => setRetailReais(e.target.value)}
                    placeholder="899.00"
                    className="input-field"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    className="text-xs font-bold text-ink"
                    title="Quanto vocês pagaram para comprar este produto. Não aparece no site."
                  >
                    Quanto vocês pagaram (R$)
                  </label>
                  <input
                    type="text"
                    value={costReais}
                    onChange={(e) => setCostReais(e.target.value)}
                    placeholder="599.00"
                    className="input-field"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-bold text-ink">Estoque</label>
                  <input
                    type="number"
                    min={0}
                    value={stock}
                    onChange={(e) => setStock(e.target.value)}
                    className="input-field"
                  />
                </div>
              </div>
              <p className="text-[11px] text-muted -mt-2">
                <strong>Preço de loja</strong>: quanto o produto custa numa loja (aparece riscado no site, ao lado do preço
                da disputa). <strong>Quanto vocês pagaram</strong>: o custo de compra do produto para a empresa. Não
                aparece no site; serve para a simulação de lucro da disputa.
              </p>
              <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                <input
                  type="checkbox"
                  checked={alwaysOn}
                  onChange={(e) => setAlwaysOn(e.target.checked)}
                  className="accent-royal"
                />
                Leilão fixo (recomeça automaticamente após encerrar)
              </label>

            </div>
            <div className="shrink-0 border-t border-line bg-surface px-6 py-4 space-y-2">
              {error && (
                <p className="text-xs font-semibold text-danger bg-danger-50 px-3 py-2 rounded-xl">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="btn-secondary"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="btn-primary flex-1"
              >
                {saving ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Salvando…
                  </>
                ) : editingId ? (
                  "Salvar alterações"
                ) : (
                  "Cadastrar produto"
                )}
              </button>
              </div>
            </div>
          </form>
        </ModalPortal>
      )}
    </div>
  );
}
