"use client";
import { useEffect, useState } from "react";
import { ACCEPT, fileMime, validateFile } from "@/lib/v2/ingest/options";
import { readDraft, writeDraft } from "@/lib/v2/ingest/draft-store";
type Item = { id: string; name: string; file?: File; selected: boolean };
const defaults = (): Item[] =>
  ["txt", "pdf", "jpg", "udf", "docx", "tiff"].map((ext) => ({
    id: ext,
    name: "deneme." + ext,
    selected: true,
  }));
export function TestFiles({
  scope,
  onUse,
  disabled,
}: {
  scope: string;
  onUse: (files: File[]) => Promise<void> | void;
  disabled?: boolean;
}) {
  const [items, set] = useState<Item[]>(defaults),
    [ready, loaded] = useState(false),
    [busy, working] = useState(false),
    [error, fail] = useState("");
  const key = scope + "/samples";
  useEffect(() => {
    let active = true;
    loaded(false);
    readDraft<Item[]>(key)
      .then((v) => {
        if (active) {
          set(v ?? defaults());
          loaded(true);
        }
      })
      .catch(() => {
        if (active) fail("Deneme seti bu tarayıcıda saklanamıyor.");
      });
    return () => {
      active = false;
    };
  }, [key]);
  async function change(next: Item[]) {
    set(next);
    try {
      await writeDraft(key, next);
    } catch {
      fail("Deneme seti değişikliği saklanamadı.");
    }
  }
  async function useSelected() {
    fail("");
    working(true);
    try {
      const files = [];
      for (const row of items.filter((i) => i.selected)) {
        if (row.file) files.push(row.file);
        else {
          const res = await fetch("/haris-samples/" + row.name);
          if (!res.ok) throw Error(row.name + " bulunamadı.");
          files.push(new File([await res.blob()], row.name, { type: fileMime(row.name, "") }));
        }
      }
      await onUse(files);
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <details className="my-3 rounded-lg border border-[#C9A961]/40 bg-[#C9A961]/5 px-4 py-3">
      <summary className="cursor-pointer font-semibold text-[#E1C887]">
        Deneme dosyaları ile test
      </summary>
      <p className="my-2 text-sm text-slate-300">
        Kısa, kurgusal örnekler. Denemede bir uzman çalışır ve yanıtlar kısa tutulur. Bağlı modeller
        kullanım hakkınızdan düşebilir.
      </p>
      <fieldset disabled={!ready || busy || disabled} className="space-y-2">
        {items.map((row) => (
          <div className="flex justify-between gap-3" key={row.id}>
            <label>
              <input
                type="checkbox"
                checked={row.selected}
                onChange={(e) =>
                  void change(
                    items.map((v) => (v.id === row.id ? { ...v, selected: e.target.checked } : v)),
                  )
                }
              />{" "}
              {row.name}
            </label>
            <button
              type="button"
              aria-label={row.name + " örneğini çıkar"}
              onClick={() => void change(items.filter((v) => v.id !== row.id))}
            >
              Çıkar
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-4 items-center pt-2">
          <label className="cursor-pointer underline">
            Örnek ekle
            <input
              className="sr-only"
              type="file"
              multiple
              accept={ACCEPT}
              onChange={(e) => {
                try {
                  const chosen = Array.from(e.target.files || []);
                  chosen.forEach(validateFile);
                  void change([
                    ...items,
                    ...chosen.map((file) => ({
                      id: crypto.randomUUID(),
                      name: file.name,
                      file,
                      selected: true,
                    })),
                  ]);
                } catch (err) {
                  fail(String(err));
                }
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" onClick={() => void change(defaults())}>
            Varsayılan seti geri getir
          </button>
          <button
            type="button"
            className="rounded bg-[#C9A961] text-slate-950 px-3 py-1"
            disabled={!items.some((v) => v.selected)}
            onClick={useSelected}
          >
            Seçili örnekleri kullan
          </button>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-amber-300">
          {error}
        </p>
      )}
    </details>
  );
}
