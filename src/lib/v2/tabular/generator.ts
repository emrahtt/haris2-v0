import type { SourceDelivery } from "../providers/model-receipt";
import {buildSourcePacket} from "../orchestra/source-packet";
import {callEvidenceModel} from "../providers/evidence-call";
import {MODEL_REGISTRY} from "../providers";
import type {WorkspaceRow} from "../workspace/db";
/**
 * HARIS v2 — Tabular Review Generator
 *
 * Legora benzeri: Birden fazla belgeyi yan yana inceleyip matris üretir.
 * Her hücre: değer + kaynak belge ref.
 *
 * AI (GPT-5.4-mini) ile her belgeden istenen sorulara cevap çıkarılır.
 */

import type { VaultDocument } from "../state/workspace-state";

export interface TabularColumn {
  id: string;
  question: string; // "Tarih nedir?" "Tutar?" "İmzalı mı?"
  type?: "text" | "date" | "number" | "boolean";
}

export interface TabularCell {
  value: string;
  sourceRef?: string; // "s.2 §3" gibi pasaj referansı
  confidence?: "high" | "medium" | "low";
  conflict?: boolean; // Diğer belgelerle çelişki var mı
}

export interface TabularReview {
  columns: TabularColumn[];
  deliveries?: SourceDelivery[];
  /** rows: { docId: { columnId: cell } } */
  rows: Record<string, Record<string, TabularCell>>;
}

/**
 * Belirli belgeler için, kullanıcının verdiği soruları AI'a sor → matris üret.
 */
export async function generateTabularReview(
  documents: VaultDocument[],
  columns: TabularColumn[],
  ws: WorkspaceRow
): Promise<TabularReview> {
  const rows: Record<string, Record<string, TabularCell>> = {};

  const deliveries:NonNullable<TabularReview["deliveries"]>=[];
  for (const doc of documents) {
    const packet = await buildSourcePacket(ws.id,ws.user_id,[doc],ws.preferences);
    const prompt = columns.map(c=>c.id+" — "+c.question).join("\n");
    const result = await callEvidenceModel(MODEL_REGISTRY.quick,
      "Her sütun kodu için value, sourceRef ve confidence içeren JSON nesnesi ver. Dosya ve sayfa göster. Bilinmeyeni belirt.",
      prompt,packet,ws.preferences.testRun ? 900 : 3000,ws.preferences.cacheEvidence,true,ws.preferences.testRun);
    deliveries.push(result.rawResponse.sourceDelivery);
    const parsed = JSON.parse(result.content.replace(/^`{3}(?:json)?\s*|\s*`{3}$/g,""));
    rows[doc.id] = {};
    for (const col of columns) {
      if (typeof parsed[col.id]?.value !== "string") throw Error(doc.filename+" için "+col.id+" yanıtı eksik.");
      rows[doc.id][col.id] = parsed[col.id];
    }
  }
  return { columns, rows, deliveries };
}

/**
 * Çelişki tespiti: aynı kolondaki değerler farklı belgelerde farklı mı?
 */
export function detectConflicts(review: TabularReview): TabularReview {
  for (const col of review.columns) {
    const values = new Map<string, string[]>(); // normalize -> docIds
    for (const [docId, cells] of Object.entries(review.rows)) {
      const v = cells[col.id]?.value;
      if (!v || v === "—") continue;
      const norm = v.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      if (!values.has(norm)) values.set(norm, []);
      values.get(norm)!.push(docId);
    }
    // Birden fazla farklı değer varsa hepsi conflict
    if (values.size > 1) {
      for (const [, cells] of Object.entries(review.rows)) {
        if (cells[col.id]) cells[col.id].conflict = true;
      }
    }
  }
  return review;
}
