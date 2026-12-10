import { extractFromFile, type ExtractResult } from "./extract";
import { suggestVisualPages } from "./visual-pages";
import { classifyDocument } from "./classify";
import { extractAndStoreEntities } from "../memory/extractor";
import { indexDocument } from "../rag/indexer";
import { updateDocument, type WorkspaceRow } from "../workspace/db";
import type { VaultDocument } from "../state/workspace-state";
import type { ExtractionMethod } from "./options";
import { consumeAiCall } from "@/lib/billing/gate";
import { incrementUsage } from "@/lib/billing/subscriptions-db";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { isDemoMode } from "@/lib/supabase/config";
import { recordActivity, withModelActivity } from "../providers/record-activity";
import type { ModelActivity } from "../providers/model-receipt";

export async function processDocument(
  ws: WorkspaceRow,
  doc: VaultDocument,
  buffer: Buffer,
  method: ExtractionMethod,
) {
  const activity: ModelActivity[] = [];
  return withModelActivity(activity, () => processStoredDocument(ws, doc, buffer, method, activity));
}

async function processStoredDocument(
  ws: WorkspaceRow, doc: VaultDocument, buffer: Buffer, method: ExtractionMethod, activity: ModelActivity[],
) {
  const receipt = { storageReceipt: isDemoMode ? "demo" as const : "supabase" as const, modelActivity: activity };
  const originals = ws.preferences?.evidenceMode === "originals";
  const image = doc.mimeType.startsWith("image/");
  const pdf = doc.mimeType === "application/pdf";
  const warnings: string[] = [];
  try {
    let result: ExtractResult;
    if (originals && image) {
      result = {
        text: "",
        pageCount: (await sharp(buffer).metadata()).pages || 1,
        method: "original",
        modelUsed: "Analiz modeline asıl evrak",
        usedAI: false,
      };
    } else {
      result = await extractFromFile(
        doc.filename,
        doc.mimeType,
        buffer,
        originals && pdf ? "fast" : method,
      );
    }
    if (result.usedAI) await consumeAiCall(ws.user_id, 1);
    if (originals && pdf && (result.incomplete || !result.text)) {
      result = {
        text: "",
        pageCount: (await PDFDocument.load(buffer)).getPageCount(),
        method: "original",
        modelUsed: "Analiz modeline asıl PDF",
        usedAI: false,
      };
    }
    if (result.incomplete || (!result.text.trim() && result.method !== "original"))
      throw Error(result.userMessage || result.error || "Belgeden metin okunamadı.");
    if (!result.usedAI && result.modelUsed)
      recordActivity("Evrak okuma", { model: result.modelUsed, modelSource: "local" });
    if (result.method === "document_ai")
      recordActivity("Evrak okuma", { model: "Google Document AI", modelSource: "service" });
    if (result.userMessage) warnings.push(result.userMessage);
    if (result.method === "original")
      warnings.push("Metin ve görseller analiz sırasında asıl evraktan okunacak.");
    let recommendedVisualPages: number[] | undefined;
    if (pdf) {
      try {
        recommendedVisualPages = await suggestVisualPages(buffer, result.text);
      } catch {
        warnings.push("Önemli sayfalar otomatik belirlenemedi. Görsel sayfaları elle seçin.");
      }
    }
    const pageCount = result.pageCount || (image ? 1 : undefined);
    const meta = {
      ...receipt,
      extractedText: result.text,
      fullTextStored: !!result.text,
      extractionMethod: result.method,
      modelUsed: result.modelUsed,
      pageCount,
      extractionDurationMs: result.durationMs,
      extractionCost: result.estimatedCost,
      recommendedVisualPages,
      warnings,
    };
    await updateDocument(ws.id, doc.id, { ...meta, status: "classifying" });
    let category = image ? "görsel" : "belge";
    let summary = "";
    if (result.text) {
      try {
        if (result.text.length > 8000)
          warnings.push(
            "Belge türü ilk 8.000 karakterden tahmin edildi. Tam metin analiz için saklandı.",
          );
        const cls = await classifyDocument(doc.filename, result.text);
        category = cls.category;
        summary = cls.summary;
        await extractAndStoreEntities(
          ws.id,
          ws.user_id,
          doc.id,
          doc.filename,
          result.text,
          category,
        );
      } catch {
        warnings.push("Sınıflama veya dava hafızası güncellenemedi.");
      }
      try {
        const stats = await indexDocument({
          workspaceId: ws.id,
          documentId: doc.id,
          text: result.text,
          metadata: { filename: doc.filename, category, mimeType: doc.mimeType },
        });
        if (stats.error)
          warnings.push("Arama dizini tamamlanamadı. Analizde saklanan metin kullanılacak.");
      } catch {
        warnings.push("Arama dizini güncellenemedi.");
      }
    }
    await updateDocument(ws.id, doc.id, {
      ...meta,
      category,
      summary,
      status: "ready",
      errorMessage: warnings.join(" "),
    });
    await incrementUsage("documents_uploaded", 1, ws.user_id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Belge işlenemedi.";
    await updateDocument(ws.id, doc.id, { ...receipt, status: "error", errorMessage: message });
    throw Error(message);
  }
}
