"use client";
import { useEffect, useState } from "react";
import type { EvidenceMode, ExtractionMethod } from "@/lib/v2/ingest/options";
export type { ExtractionMethod } from "@/lib/v2/ingest/options";
export interface ReadingChoice {
  evidenceMode: EvidenceMode;
  method: ExtractionMethod;
  cacheEvidence: boolean;
  testRun: boolean;
}
export const defaultReading: ReadingChoice = {
  evidenceMode: "text",
  method: "auto",
  cacheEvidence: false,
  testRun: false,
};
const modes: { id: EvidenceMode; name: string; detail: string }[] = [
  {
    id: "text",
    name: "Metni çıkar",
    detail: "Okunabilir metin doğrudan alınır. Taramalar seçtiğiniz OCR motoruyla okunur.",
  },
  {
    id: "originals",
    name: "Her modele asıl evrakları ver",
    detail:
      "PDF ve görselleri her model kendi okur. Word’ün aslı OpenAI’a, metni ve görselleri Claude’a gider. UDF metin ve ekleriyle, TIFF sayfa görüntüleriyle gönderilir.",
  },
  {
    id: "visuals",
    name: "Metin ve önemli görseller",
    detail:
      "Tam metinle birlikte işaretlediğiniz görsel ve PDF sayfaları aynı analiz isteğine eklenir.",
  },
];
export function ReadingOptions({
  value,
  onChange,
  disabled = false,
}: {
  value: ReadingChoice;
  onChange: (v: ReadingChoice) => void;
  disabled?: boolean;
}) {
  const [config, set] = useState<{
    models: { gemini: string; claude: string; openai: string };
    documentAi: boolean;
    analysis: string[];
  } | null>(null);
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    fetch("/api/v2/reading-options")
      .then(async (r) => {
        if (!r.ok) throw Error();
        const data = await r.json();
        if (active) set(data);
      })
      .catch(() => {
        if (active) fail("Sunucudaki model adları okunamadı.");
      });
    return () => {
      active = false;
    };
  }, []);
  const m = config?.models;
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="font-semibold mb-2">Analiz modellerine ne gönderilsin?</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {modes.map((o) => (
          <label
            className={
              "cursor-pointer border rounded-lg p-3 " +
              (o.id === value.evidenceMode ? "border-[#C9A961] bg-[#C9A961]/10" : "border-white/15")
            }
            key={o.id}
          >
            <input
              type="radio"
              name="evidence-mode"
              checked={value.evidenceMode === o.id}
              onChange={() => onChange({ ...value, evidenceMode: o.id })}
            />
            <strong className="ml-2 text-sm">{o.name}</strong>
            <span className="block mt-1 text-xs text-slate-300">{o.detail}</span>
          </label>
        ))}
      </div>
      {value.evidenceMode !== "originals" && (
        <label className="block text-sm">
          Metin okuma yöntemi
          <select
            value={value.method}
            onChange={(e) => onChange({ ...value, method: e.target.value as ExtractionMethod })}
            className="ml-3 bg-slate-900 border border-white/20 rounded p-2"
          >
            <option value="auto">Akıllı · yerel okuma, gerekirse {m?.gemini || "Gemini"}</option>
            <option value="fast">Yerel metin · OCR çağrısı yapmaz</option>
            <option value="gemini_vision">Google · {m?.gemini || "Gemini"}</option>
            <option value="claude_vision">Anthropic · {m?.claude || "Claude"}</option>
            <option value="openai_vision">OpenAI · {m?.openai || "GPT"}</option>
            <option value="document_ai" disabled={!config?.documentAi}>
              Google Document AI OCR{config?.documentAi ? "" : " · bağlantı gerekli"}
            </option>
          </select>
        </label>
      )}
      <label className="block text-xs text-slate-300">
        <input
          type="checkbox"
          checked={value.cacheEvidence}
          onChange={(e) => onChange({ ...value, cacheEvidence: e.target.checked })}
        />{" "}
        Tekrar analiz için belge önbelleğini kullan (Claude). Dava içindeki Belge okuma bölümünden
        değiştirebilirsiniz.
      </label>
      {value.testRun && (
        <label className="block text-amber-200 text-xs">
          <input type="checkbox" checked onChange={() => onChange({ ...value, testRun: false })} />{" "}
          Kısa deneme etkin. Tam analize dönmek için işareti kaldırın.
        </label>
      )}
      {config?.analysis.length ? (
        <p className="text-xs text-slate-300">
          Analizde kullanılan model ayarları · {config.analysis.join(", ")}
        </p>
      ) : null}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
