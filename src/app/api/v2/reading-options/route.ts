import { getOcrModels } from "@/lib/v2/ingest/ocr-config";
import { documentAiConfigured } from "@/lib/v2/ingest/document-ai";
import { MODEL_REGISTRY } from "@/lib/v2/providers";
export const dynamic = "force-dynamic";
export function GET() {
  const models = getOcrModels();
  return Response.json({
    models,
    documentAi: documentAiConfigured(),
    analysis: [...new Set(Object.values(MODEL_REGISTRY).map((m) => m.modelId))],
  });
}
