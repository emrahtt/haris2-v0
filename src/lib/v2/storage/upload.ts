/**
 * HARIS v2 — Supabase Storage Helper
 *
 * Belgeleri "workspace-documents" bucket'ına yükler.
 * Demo modda no-op (orijinal byte'lar bellek dışına gitmez, sadece extracted_text).
 *
 * Bucket yapısı:
 *   workspace-documents/{userId}/{workspaceId}/{docId}_{filename}
 */

import { createClient } from "@/lib/supabase/server";
import { isDemoMode } from "@/lib/supabase/config";

export const BUCKET = "workspace-documents";

const demoFiles = new Map<string, Buffer>();

export function documentPath(userId: string, workspaceId: string, docId: string, filename: string) {
  return [userId, workspaceId, docId + "_" + filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100)].join("/");
}

export async function readOriginal(userId: string, path: string): Promise<Buffer> {
  if (!path.startsWith(userId + "/") || path.split("/").length !== 3 || path.includes(".."+"/")) throw Error("Bu asıl evraka erişilemiyor.");
  if (isDemoMode) {
    const file = demoFiles.get(path);
    if (file) return file;
    throw Error("Örneğin aslı bellekte yok. Dosyayı yeniden ekleyin.");
  }
  const db = await createClient();
  if (!db) throw Error("Dosya deposuna bağlanılamadı.");
  const { data, error } = await db.storage.from(BUCKET).download(path);
  if (error || !data) throw Error("Asıl dosya depodan alınamadı. Belgeyi yeniden yükleyin.");
  return Buffer.from(await data.arrayBuffer());
}

export interface UploadResult {
  storagePath?: string;
  publicUrl?: string;
  error?: string;
}

export async function uploadDocumentToStorage(
  userId: string,
  workspaceId: string,
  docId: string,
  filename: string,
  buffer: Buffer,
  mimeType: string
): Promise<UploadResult> {
  const storagePath = documentPath(userId, workspaceId, docId, filename);
  if (isDemoMode) {
    demoFiles.set(storagePath, buffer);
    return { storagePath };
  }

  const supabase = await createClient();
  if (!supabase) {
    return { error: "Supabase client alınamadı" };
  }


  try {
    const { error: uploadError } = await supabase.storage
      .from(BUCKET)
      .upload(storagePath, buffer, {
        contentType: mimeType,
        upsert: false,
      });

    if (uploadError) {
      // Bucket yoksa otomatik oluştur denemesi
      if (uploadError.message?.includes("not found") || uploadError.message?.includes("bucket")) {
        return {
          error: `Bucket "${BUCKET}" Supabase'de oluşturulmalı. Dashboard → Storage → New bucket.`,
        };
      }
      return { error: uploadError.message };
    }

    return { storagePath };
  } catch (e) {
    return { error: String(e).slice(0, 200) };
  }
}

export async function getDocumentDownloadUrl(
  storagePath: string,
  expiresInSeconds = 3600
): Promise<string | null> {
  if (storagePath.startsWith("demo://")) return null;
  const supabase = await createClient();
  if (!supabase) return null;
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);
  if (error) return null;
  return data?.signedUrl ?? null;
}

export async function deleteDocumentFromStorage(
  storagePath: string
): Promise<boolean> {
  if (storagePath.startsWith("demo://")) return true;
  const supabase = await createClient();
  if (!supabase) return false;
  const { error } = await supabase.storage.from(BUCKET).remove([storagePath]);
  return !error;
}
