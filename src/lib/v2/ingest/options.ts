export type EvidenceMode = "text" | "originals" | "visuals";
export type ExtractionMethod =
  | "auto"
  | "fast"
  | "claude_vision"
  | "openai_vision"
  | "gemini_vision"
  | "document_ai"
  | "best_of_3";
export const FILE_LIMIT = 50 * 1024 * 1024;
export const METHODS: ExtractionMethod[] = [
  "auto",
  "fast",
  "gemini_vision",
  "claude_vision",
  "openai_vision",
  "document_ai",
  "best_of_3",
];

export function fileMime(name: string, supplied: string) {
  const types: Record<string, string> = {
    pdf: "application/pdf",
    udf: "application/octet-stream",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    txt: "text/plain",
    md: "text/markdown",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    tif: "image/tiff",
    tiff: "image/tiff",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
  };
  return types[name.toLowerCase().split(".").pop() || ""] || supplied || "application/octet-stream";
}
export const ACCEPT = ".pdf,.docx,.udf,.txt,.md,.jpg,.jpeg,.png,.webp,.gif,.tif,.tiff";
export function validateFile(file: { name: string; size: number }) {
  if (!file.name.trim() || file.name.length > 240 || /[\\/\x00-\x1f]/.test(file.name))
    throw Error("Dosya adı geçersiz.");
  if (!ACCEPT.split(",").some((ext) => file.name.toLowerCase().endsWith(ext)))
    throw Error(file.name + " için desteklenen bir dosya türü seçin.");
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > FILE_LIMIT)
    throw Error(file.name + " boş veya 50 MiB sınırını aşıyor.");
}
export function parsePageSelection(value: string, count: number): number[] {
  const pages = new Set<number>();
  for (const item of value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(item);
    const first = Number(match?.[1]),
      last = Number(match?.[2] ?? first);
    if (!match || first < 1 || first > last || last > count)
      throw Error("Sayfa aralığı geçersiz. Son sayfa " + count + ".");
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}
export function documentPreview(doc: import("../state/workspace-state").VaultDocument) {
  const text = doc.extractedText;
  return { ...doc, extractedLength: text?.length ?? 0, extractedText: text?.slice(0, 1500) };
}
