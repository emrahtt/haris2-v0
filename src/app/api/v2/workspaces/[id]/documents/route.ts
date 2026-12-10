import { NextRequest, NextResponse } from "next/server";
import { uuid } from "@/lib/v2/utils/uuid";
import { getCurrentUserId } from "@/lib/v2/workspace/auth";
import {
  addDocument,
  claimDocument,
  updateDocument,
  deleteDocument,
  getDocument,
  getWorkspace,
  type WorkspaceRow,
} from "@/lib/v2/workspace/db";
import {
  BUCKET,
  documentPath,
  readOriginal,
  uploadDocumentToStorage,
} from "@/lib/v2/storage/upload";
import type { VaultDocument } from "@/lib/v2/state/workspace-state";
import {
  validateFile,
  fileMime,
  METHODS,
  parsePageSelection,
  type ExtractionMethod,
} from "@/lib/v2/ingest/options";
import { processDocument } from "@/lib/v2/ingest/process-document";
import { isDemoMode } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { assertUserCanUseAi } from "@/lib/billing/gate";

export const runtime = "nodejs";
export const maxDuration = 300;
type Params = { params: Promise<{ id: string }> };
const reply = (error: string, status = 400) => NextResponse.json({ error }, { status });

function busy(ws: WorkspaceRow) {
  return ws.orchestration_status === "running" && Date.parse(ws.updated_at) > Date.now() - 360_000;
}
function stale(doc: VaultDocument) {
  return (
    ["classifying", "extracting"].includes(doc.status) &&
    Date.parse(doc.updatedAt || doc.uploadedAt) < Date.now() - 360_000
  );
}
async function finish(
  ws: WorkspaceRow,
  doc: VaultDocument,
  method: ExtractionMethod,
  data?: Buffer,
  reread = false,
) {
  if (!METHODS.includes(method)) return reply("Okuma yöntemi geçersiz.");
  if (doc.status === "ready" && !reread) return NextResponse.json({ id: doc.id, status: "ready" });
  if (
    !(reread && doc.status === "ready") &&
    !stale(doc) &&
    !["uploading", "error"].includes(doc.status)
  )
    return reply("Belge işleniyor. Durumu yenileyin.", 409);
  const path = doc.storagePath ?? documentPath(ws.user_id, ws.id, doc.id, doc.filename);
  if (!path.startsWith(ws.user_id + "/" + ws.id + "/"))
    return reply("Asıl evrak bu davaya ait değil.", 409);
  const bytes = data ?? (await readOriginal(ws.user_id, path));
  if (bytes.length !== doc.sizeBytes) return reply("Yüklenen dosya boyutu eşleşmedi.");
  if (!doc.storageReceipt)
    await updateDocument(ws.id, doc.id, { storageReceipt: isDemoMode ? "demo" : "supabase" });
  if (method !== "fast" && ws.preferences?.evidenceMode !== "originals") {
    const quota = await assertUserCanUseAi(ws.user_id, 1);
    if (!quota.allowed) return reply(quota.reason || "Kullanım hakkı doldu.", 402);
  }
  if (!(await claimDocument(ws.id, doc.id, doc.status)))
    return reply("Belge başka bir istekte işleniyor.", 409);
  await processDocument(ws, doc, bytes, method);
  return NextResponse.json({ id: doc.id, status: "ready" });
}

export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  if (!(await getWorkspace(id, await getCurrentUserId()))) return reply("Dava bulunamadı.", 404);
  const doc = await getDocument(id, req.nextUrl.searchParams.get("docId") || "");
  if (!doc) return reply("Belge bulunamadı.", 404);
  const text = doc.extractedText || "";
  // UTF-16 vekil çiftini bölmeden uzun yanıtı akıt.
  let offset = 0;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= text.length) {
        controller.close();
        return;
      }
      let end = Math.min(offset + 32768, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      controller.enqueue(encoder.encode(text.slice(offset, end)));
      offset = end;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Haris-Text-Length": String(text.length),
    },
  });
}

export async function POST(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const ws = await getWorkspace(id, userId);
  if (!ws) return reply("Dava bulunamadı.", 404);
  if (busy(ws)) return reply("Analiz bitince belgeler değiştirilebilir.", 409);
  try {
    if (req.headers.get("content-type")?.includes("application/json")) {
      const body = await req.json();
      if (body.action === "prepare") {
        validateFile({ name: body.name, size: body.size });
        if (
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.docId)
        )
          return reply("Dosya kodu geçersiz.");
        const doc: VaultDocument = {
          id: body.docId,
          filename: body.name,
          mimeType: fileMime(body.name, ""),
          sizeBytes: body.size,
          uploadedAt: new Date().toISOString(),
          status: "uploading",
        };
        const path = documentPath(userId, id, doc.id, doc.filename);
        const db = await createClient();
        if (!db) return reply("Dosya deposu bağlı değil.", 503);
        const existing = await getDocument(id, doc.id);
        if (
          existing &&
          (existing.filename !== doc.filename || existing.sizeBytes !== doc.sizeBytes)
        )
          return reply("Dosya kodu başka bir belgeye ait.", 409);
        if (!existing) await addDocument(id, userId, { ...doc, storagePath: path });
        if (existing?.status === "ready") return NextResponse.json({ ready: true });
        if (
          existing &&
          existing.status !== "uploading" &&
          existing.status !== "error" &&
          !stale(existing)
        )
          return reply("Belge işleniyor.", 409);
        if (existing) {
          const info = await db.storage.from(BUCKET).info(path);
          if (info.data) return NextResponse.json({ stored: true });
        }
        const { data, error } = await db.storage
          .from(BUCKET)
          .createSignedUploadUrl(path, { upsert: false });
        if (error || !data) return reply("Özel dosya alanı yükleme izni vermedi.", 403);
        return NextResponse.json({ path, token: data.token });
      }
      if (body.action !== "finish") return reply("İşlem geçersiz.");
      const doc = await getDocument(id, body.docId);
      return doc ? await finish(ws, doc, body.method ?? "auto") : reply("Belge bulunamadı.", 404);
    }
    // Eski istemci ve yerel deneme için form yüklemesi.
    const form = await req.formData();
    const files = form.getAll("files");
    const method = String(form.get("extractionMethod") || "auto") as ExtractionMethod;
    if (!files.length || !METHODS.includes(method)) return reply("Dosya veya okuma yöntemi eksik.");
    const documents = [];
    for (const file of files) {
      if (typeof file === "string") return reply("Dosya bekleniyor.");
      validateFile(file);
      const buffer = Buffer.from(await file.arrayBuffer());
      const doc: VaultDocument = {
        id: uuid(),
        filename: file.name,
        mimeType: fileMime(file.name, file.type),
        sizeBytes: file.size,
        status: "uploading",
        uploadedAt: new Date().toISOString(),
      };
      const upload = await uploadDocumentToStorage(
        userId,
        id,
        doc.id,
        doc.filename,
        buffer,
        doc.mimeType,
      );
      if (!upload.storagePath) return reply(upload.error || "Asıl evrak kaydedilemedi.", 502);
      doc.storagePath = upload.storagePath;
      await addDocument(id, userId, doc);
      const result = await finish(ws, doc, method, buffer);
      if (!result.ok) return result;
      documents.push({ id: doc.id, filename: doc.filename });
    }
    return NextResponse.json({ uploaded: documents.length, method, documents }, { status: 201 });
  } catch (e) {
    return reply(e instanceof Error ? e.message : "Belge yüklenemedi.", 422);
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const userId = await getCurrentUserId();
  const docId = req.nextUrl.searchParams.get("docId");
  if (!docId) {
    return NextResponse.json({ error: "docId eksik" }, { status: 400 });
  }
  const ws = await getWorkspace(id, userId);
  if (!ws) {
    return NextResponse.json({ error: "Workspace yok" }, { status: 404 });
  }
  try {
    if (busy(ws)) return reply("Analiz bitince belgeler değiştirilebilir.", 409);
    await deleteDocument(id, docId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e).slice(0, 200) }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const ws = await getWorkspace(id, await getCurrentUserId());
  if (!ws) return reply("Dava bulunamadı.", 404);
  if (busy(ws)) return reply("Analiz bitince belgeler değiştirilebilir.", 409);
  const doc = await getDocument(id, req.nextUrl.searchParams.get("docId") || "");
  if (!doc) return reply("Belge bulunamadı.", 404);
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "visual") {
      const pages = parsePageSelection(String(body.pages || ""), doc.pageCount || 1);
      await updateDocument(id, doc.id, { visualPages: pages, visualFile: body.include === true });
      return NextResponse.json({ visualPages: pages, visualFile: body.include === true });
    }
    return await finish(ws, doc, body.method || "auto", undefined, true);
  } catch (e) {
    return reply(e instanceof Error ? e.message : "Belge güncellenemedi.", 422);
  }
}
