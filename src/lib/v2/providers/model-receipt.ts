import type { AnthropicEffort } from "./anthropic-effort";

export interface ModelIdentity {
  model: string;
  modelSource: "response" | "request" | "local" | "service";
}

export interface ModelActivity extends ModelIdentity {
  operation: string;
}

export interface SourceDelivery {
  operation?: string;
  model: string;
  modelSource?: ModelIdentity["modelSource"];
  accepted: string[];
  requestedEffort?: AnthropicEffort;
  activity?: ModelActivity[];
}

export function identifyModel(response: unknown, requestModel: string): ModelIdentity {
  const data = response as { modelVersion?: unknown; model?: unknown } | null;
  const id = data?.modelVersion || data?.model;
  return typeof id === "string" && id.trim()
    ? { model: id.trim(), modelSource: "response" }
    : { model: requestModel, modelSource: "request" };
}

export function deliveryOf(raw: unknown): SourceDelivery | undefined {
  const r = raw as { response?: unknown; sourceDelivery?: SourceDelivery } | null;
  const receipt = r?.sourceDelivery;
  if (!receipt?.model || !Array.isArray(receipt.accepted)) return undefined;
  return receipt.modelSource ? receipt : { ...receipt, ...identifyModel(r?.response, receipt.model) };
}

export function modelLabel(identity: Pick<SourceDelivery, "model" | "modelSource" | "requestedEffort">): string {
  const model = identity.model + (identity.requestedEffort ? " · istenen seviye: " + identity.requestedEffort.toUpperCase() : "");
  switch (identity.modelSource) {
    case "response": return model;
    case "local": return model + " · yerel işlem";
    case "service": return model + " · OCR hizmeti";
    default: return model + " · istekteki model adı";
  }
}
