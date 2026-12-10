"use client";

/**
 * HARIS v2 — Yeni Workspace / Onboarding
 * Sprint 11.2: Gerçek API çağrısı + upload.
 *
 * Karar 1 (kullanıcı onaylı): EN AZ 1 BELGE ZORUNLU
 */

import { uuid } from "@/lib/v2/utils/uuid";
import { useState, useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FlowStepper } from "@/components/flow/flow-stepper";

import {
  ReadingOptions,
  defaultReading,
  type ReadingChoice,
} from "@/components/v2/vault/method-picker";
import { TestFiles } from "@/components/v2/vault/test-files";
import { jsonReply, uploadCaseFile, uploadStageText, type UploadStage } from "@/lib/v2/ingest/upload-client";
import { readDraft, writeDraft } from "@/lib/v2/ingest/draft-store";
import { ACCEPT, validateFile } from "@/lib/v2/ingest/options";
interface Draft {
  files: PendingFile[];
  title: string;
  court: string;
  esasNo: string;
  quickStartId: string | null;
  reading: ReadingChoice;
  caseId: string | null;
}
interface PendingFile {
  id: string;
  file: File;
  status: "queued" | "uploading" | "ready" | "error";
  stage?: UploadStage;
}

const QUICK_START_OPTIONS = [
  {
    id: "complaint",
    icon: "📋",
    label: "Şikâyet Dilekçesi",
    desc: "Yeni dava açıyorum",
    case_type: "şikayet",
  },
  {
    id: "response",
    icon: "⚖️",
    label: "Cevap Dilekçesi",
    desc: "Aleyhime dava açıldı",
    case_type: "cevap",
  },
  {
    id: "expert_obj",
    icon: "📑",
    label: "Bilirkişi İtirazı",
    desc: "Rapora itiraz edeceğim",
    case_type: "bilirkişi_itiraz",
  },
  {
    id: "appeal",
    icon: "🔍",
    label: "Temyiz / İstinaf",
    desc: "Karara karşı kanun yolu",
    case_type: "temyiz",
  },
];

export function NewCaseForm({ userId }: { userId: string }) {
  const router = useRouter();
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [quickStartId, setQuickStartId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [court, setCourt] = useState("");
  const [esasNo, setEsasNo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const [reading, setReading] = useState<ReadingChoice>(defaultReading);
  const [caseId, setCaseId] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  const finished = useRef(false);
  const key = userId + "/new-case";
  useEffect(() => {
    let active = true;
    readDraft<Draft>(key)
      .then((d) => {
        if (!active) return;
        if (d) {
          setFiles(d.files);
          setCourt(d.court);
          setTitle(d.title);
          setEsasNo(d.esasNo);
          setQuickStartId(d.quickStartId);
          setReading(d.reading);
          setCaseId(d.caseId);
        }
        setDraftReady(true);
      })
      .catch(() => {
        if (active) {
          setError("Yerel taslak okunamadı. Sayfadan çıkmadan davayı kaydedin.");
          setDraftReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [key]);
  useEffect(() => {
    if (draftReady && !finished.current)
      void writeDraft(key, { files, title, court, esasNo, quickStartId, reading, caseId }).catch(
        () => setError("Tarayıcıda taslak saklanamadı. Davayı kaydetmeden sayfadan çıkmayın."),
      );
  }, [key, draftReady, files, title, court, esasNo, quickStartId, reading, caseId]);
  const addFiles = useCallback((newFiles: FileList | File[]) => {
    try {
      Array.from(newFiles).forEach(validateFile);
    } catch (e) {
      setError(String(e));
      return;
    }
    const pending: PendingFile[] = Array.from(newFiles).map((f) => ({
      id: uuid(),
      file: f,
      status: "queued",
    }));
    setFiles((prev) => [...prev, ...pending]);
  }, []);

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (e.dataTransfer?.files?.length) {
        addFiles(e.dataTransfer.files);
      }
    },
    [addFiles],
  );

  const canProceed = draftReady;

  const handleCreate = async () => {
    if (!canProceed) return;
    setIsCreating(true);
    setError(null);
    try {
      // 1. Workspace oluştur
      setProgress("Dava kaydediliyor…");
      const caseType = QUICK_START_OPTIONS.find((q) => q.id === quickStartId)?.case_type ?? "";
      const target = caseId || uuid();
      if (!caseId) {
        setCaseId(target);
        await writeDraft(key, {
          files,
          title,
          court,
          esasNo,
          quickStartId,
          reading,
          caseId: target,
        });
      }
      await jsonReply(
        await fetch("/api/v2/workspaces", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: target,
            title: title.trim() || "Yeni Dava",
            case_type: caseType,
            preferences: { court, esasNo, ...reading },
          }),
        }),
      );
      if (caseId)
        await jsonReply(
          await fetch("/api/v2/workspaces/" + target, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: title.trim() || "Yeni Dava",
              case_type: caseType,
              preferences: { court, esasNo, ...reading },
            }),
          }),
        );
      for (const item of files.filter((f) => f.status !== "ready")) {
        setProgress(item.file.name + " yükleniyor…");
        try {
          await uploadCaseFile(target, item.id, item.file, reading.method, stage => {
            setProgress(item.file.name + " · " + uploadStageText[stage]);
            setFiles(prev => prev.map(f => f.id === item.id ? { ...f, status: "uploading", stage } : f));
          });
        } catch (error) {
          setFiles(prev => prev.map(f => f.id === item.id ? { ...f, status: "error" } : f));
          throw error;
        }
        setFiles((prev) => prev.map((f) => (f.id === item.id ? { ...f, status: "ready" } : f)));
      }
      finished.current = true;
      await writeDraft(key, undefined).catch(() => {});
      setProgress("Workspace'e yönlendiriliyor…");
      router.push(`/v2/workspaces/${target}`);
    } catch (e) {
      finished.current = false;
      setError(String(e));
      setIsCreating(false);
      setProgress(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-6 py-10">
      <div className="mb-8">
        <Link href="/v2" className="inline-block text-sm text-slate-400 hover:text-slate-200 mb-6">
          ← Başlangıç
        </Link>
        <FlowStepper current={files.length > 0 ? "documents" : "open"} className="mb-8" />
        <h1
          className="text-3xl font-bold mb-2"
          style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
        >
          Yeni dava aç
        </h1>
        <p className="text-slate-400">
          Belgelerinizi sürükleyin. Orkestra Şefi ve uzman ajanlar inceleyip karşılayacak.
        </p>
      </div>

      <div className="mb-6">
        <label className="block text-xs uppercase tracking-widest text-slate-500 mb-2">
          Dava Başlığı (opsiyonel)
        </label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Davanıza bir ad verin"
          className="w-full px-4 py-3 rounded-lg bg-white/[0.03] border border-white/10 focus:border-[#C9A961]/50 focus:outline-none focus:ring-1 focus:ring-[#C9A961]/30 text-slate-100 placeholder:text-slate-500"
        />
      </div>

      <div className="mb-6 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-xs uppercase tracking-widest text-slate-500 mb-2">
            Mahkeme
          </label>
          <input
            value={court}
            onChange={(e) => setCourt(e.target.value)}
            placeholder="Örn. İstanbul 4. Asliye Hukuk"
            className="w-full px-4 py-3 rounded-lg bg-white/[0.03] border border-white/10 text-slate-100 placeholder:text-slate-500"
          />
        </div>
        <div>
          <label className="block text-xs uppercase tracking-widest text-slate-500 mb-2">
            Esas No
          </label>
          <input
            value={esasNo}
            onChange={(e) => setEsasNo(e.target.value)}
            placeholder="2025/1234"
            className="w-full px-4 py-3 rounded-lg bg-white/[0.03] border border-white/10 text-slate-100 placeholder:text-slate-500"
          />
        </div>
      </div>

      <div className="mb-6">
        <label className="block text-xs uppercase tracking-widest text-slate-500 mb-3">
          Hızlı Başlangıç (opsiyonel)
        </label>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {QUICK_START_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              onClick={() => setQuickStartId(quickStartId === opt.id ? null : opt.id)}
              className={`p-3 rounded-lg border text-left transition ${
                quickStartId === opt.id
                  ? "border-[#C9A961] bg-[#C9A961]/10"
                  : "border-white/10 hover:border-white/30 bg-white/[0.02]"
              }`}
            >
              <div className="text-xl mb-1">{opt.icon}</div>
              <div className="text-sm font-medium">{opt.label}</div>
              <div className="text-xs text-slate-500 mt-0.5">{opt.desc}</div>
            </button>
          ))}
        </div>
      </div>

      <ReadingOptions value={reading} onChange={setReading} disabled={isCreating || !draftReady} />
      <TestFiles
        scope={key}
        disabled={isCreating || !draftReady}
        onUse={(f) => {
          addFiles(f);
          setReading((r) => ({ ...r, testRun: true }));
        }}
      />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={`mb-4 rounded-2xl border-2 border-dashed p-12 text-center transition ${
          dragOver
            ? "border-[#C9A961] bg-[#C9A961]/10"
            : "border-white/15 hover:border-white/30 bg-white/[0.02]"
        }`}
      >
        <div className="text-5xl mb-3">📁</div>
        <div className="text-lg font-semibold mb-2">Dosyalarınızı buraya sürükleyin</div>
        <div className="text-sm text-slate-400 mb-4">
          PDF · Word · UDF · JPG · TIFF · TXT — dosya başına 50 MiB
        </div>
        <p className="mb-3 text-xs text-slate-400">Dosyaları seçip “Yeni dava aç” düğmesine basın. Yükleme durumunu her evrakın yanında görebilirsiniz.</p>
        <label className="inline-block">
          <input
            type="file"
            multiple
            accept={ACCEPT}
            disabled={isCreating || !draftReady}
            className="hidden"
            onChange={(e) => e.target.files && addFiles(e.target.files)}
          />
          <span className="px-5 py-2 rounded-lg bg-[#C9A961] text-[#0A1628] font-semibold cursor-pointer hover:bg-[#e6c479] transition">
            Dosya Seç
          </span>
        </label>
      </div>

      {files.length > 0 && (
        <div className="mb-6">
          <div className="text-xs uppercase tracking-widest text-slate-500 mb-2">
            {files.length} Belge Yüklenecek
          </div>
          <div className="space-y-2">
            {files.map((f) => (
              <div
                key={f.id}
                className="flex items-center gap-3 p-3 rounded-lg bg-white/[0.03] border border-white/10"
              >
                <span className="text-lg">📄</span>
                <div className="flex-1 min-w-0">
                  <div className="text-sm truncate">
                    {f.file.name}
                    <span className="block text-xs text-slate-400">
                      {f.status === "ready" ? "İşleme tamamlandı"
                        : f.status === "error" ? (f.stage === "stored" ? "Supabase’e yüklendi · işlem sonucu alınamadı" : "İşlem sonucu alınamadı")
                        : f.stage ? uploadStageText[f.stage] : "Seçildi · yükleme bekliyor"}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">{(f.file.size / 1024).toFixed(1)} KB</div>
                </div>
                <button
                  onClick={() => removeFile(f.id)}
                  className="text-slate-500 hover:text-rose-400 px-2"
                  disabled={isCreating}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="mb-4 p-4 rounded-lg border border-rose-500/30 bg-rose-500/10 text-sm text-rose-200">
          <strong>Hata:</strong> {error}
        </div>
      )}

      {progress && (
        <div role="status" className="mb-4 p-4 rounded-lg border border-[#C9A961]/30 bg-[#C9A961]/10 text-sm text-[#C9A961]">
          <span className="inline-block animate-spin mr-2">⟳</span>
          {progress}
        </div>
      )}

      <div className="flex items-center justify-between">
        <div className="text-xs text-slate-500">
          {files.length
            ? files.length + " belge seçildi"
            : "Belgeleri dava açıldıktan sonra da ekleyebilirsiniz."}
        </div>
        <button
          onClick={handleCreate}
          disabled={!canProceed || isCreating}
          className={`px-6 py-3 rounded-lg font-semibold transition ${
            canProceed && !isCreating
              ? "bg-[#C9A961] text-[#0A1628] hover:bg-[#e6c479]"
              : "bg-white/5 text-slate-500 cursor-not-allowed"
          }`}
        >
          {isCreating ? "İşleniyor…" : "Yeni dava aç"}
        </button>
      </div>
    </div>
  );
}
