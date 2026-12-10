"use client";
import { createClient } from "@/lib/supabase/client";
import { fileMime, validateFile, type ExtractionMethod } from "./options";

export async function jsonReply(res: Response) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Error(
      body.error ||
        (res.status === 413
          ? "Yükleme boyutu sınırı aşıldı."
          : "İstek tamamlanamadı (" + res.status + ")."),
    );
  return body;
}
export type UploadStage = "uploading" | "stored" | "demo";

export const uploadStageText: Record<UploadStage, string> = {
  uploading: "Supabase’e yükleniyor",
  stored: "Supabase’e yüklendi · evrak işleniyor",
  demo: "Yerel denemede işleniyor",
};

export async function uploadCaseFile(
  caseId: string,
  id: string,
  file: File,
  method: ExtractionMethod,
  onProgress?: (stage: UploadStage) => void,
) {
  validateFile(file);
  const url = "/api/v2/workspaces/" + caseId + "/documents";
  const db = createClient();
  if (!db) {
    onProgress?.("demo");
    const form = new FormData();
    form.append("files", file);
    form.append("extractionMethod", method);
    return jsonReply(await fetch(url, { method: "POST", body: form }));
  }
  const post = async (body: object) =>
    jsonReply(
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const prepared = await post({ action: "prepare", docId: id, name: file.name, size: file.size });
  if (prepared.ready) return;
  if (!prepared.stored) onProgress?.("uploading");
  if (!prepared.stored) {
    const { error } = await db.storage
      .from("workspace-documents")
      .uploadToSignedUrl(prepared.path, prepared.token, file, {
        contentType: fileMime(file.name, file.type),
      });
    if (error)
      throw Error(
        file.name +
          " yüklenemedi. Depolama kotasını ve boyut sınırını kontrol edin. " +
          error.message,
      );
  }
  onProgress?.("stored");
  try {
    return await post({ action: "finish", docId: id, method });
  } catch (error) {
    const message = error instanceof Error ? error.message : "İşlem sonucu alınamadı.";
    throw Error("Dosya Supabase’e yüklendi. HARİS’te yeniden deneyin. " + message);
  }
}
