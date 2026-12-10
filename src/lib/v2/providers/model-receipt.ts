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

export function modelLabel(identity: Pick<SourceDelivery, "model" | "modelSource">): string {
  switch (identity.modelSource) {
    case "response": return identity.model;
    case "local": return identity.model + " · yerel işlem";
    case "service": return identity.model + " · OCR hizmeti";
    default: return identity.model + " · istekteki model adı";
  }
}
