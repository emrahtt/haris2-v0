import { createSign } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { splitPdf } from "./pdf-utils";
import { formatPdfOcrPages } from "./pdf-coverage";

type CloudPage = {
  pageNumber: number;
  layout?: { textAnchor?: { textSegments?: { startIndex?: string; endIndex: string }[] } };
};
const processorPattern =
  /^projects\/[\w-]+\/locations\/([a-z0-9-]+)\/processors\/[\w-]+(?:\/processorVersions\/[\w.-]+)?$/;
export function documentAiConfigured() {
  return (
    processorPattern.test(process.env.GOOGLE_DOCUMENT_AI_PROCESSOR || "") &&
    Boolean(
      process.env.GOOGLE_DOCUMENT_AI_CREDENTIALS || process.env.GOOGLE_DOCUMENT_AI_ACCESS_TOKEN,
    )
  );
}

async function accessToken() {
  if (process.env.GOOGLE_DOCUMENT_AI_ACCESS_TOKEN)
    return process.env.GOOGLE_DOCUMENT_AI_ACCESS_TOKEN;
  const account = JSON.parse(process.env.GOOGLE_DOCUMENT_AI_CREDENTIALS || "{}");
  if (!account.client_email || !account.private_key)
    throw Error("Document AI hizmet hesabı yapılandırılmamış.");
  const audience = "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const encode = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: audience,
      iat: now,
      exp: now + 3600,
    });
  const signature = createSign("RSA-SHA256").update(body).sign(account.private_key, "base64url");
  const res = await fetch(audience, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: body + "." + signature,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("Document AI kimlik doğrulaması başarısız (" + res.status + ").");
  const json = await res.json();
  if (!json.access_token) throw Error("Document AI erişim belirteci alınamadı.");
  return String(json.access_token);
}
export async function documentAiOcr(buffer: Buffer, mime: string) {
  const processor = process.env.GOOGLE_DOCUMENT_AI_PROCESSOR || "";
  const match = processorPattern.exec(processor);
  if (!match || !documentAiConfigured())
    throw Error("Google Document AI bağlı değil. İşlemci ve sunucu kimliği gerekiyor.");
  let chunks = [{ data: buffer, startPage: 1, endPage: 1 }];
  if (mime === "application/pdf") {
    const count = (await PDFDocument.load(buffer)).getPageCount();
    if (!count) throw Error("PDF sayfa sayısı doğrulanamadı.");
    const parts = await splitPdf(buffer, 15);
    if (!parts?.length || parts.at(-1)?.endPage !== count)
      throw Error("Document AI için PDF bölünemedi.");
    chunks = parts;
  } else if (mime === "image/tiff") {
    const count = (await sharp(buffer).metadata()).pages || 1;
    if (count > 15)
      throw Error("Document AI için TIFF dosyasını en fazla 15 sayfalık bölümlere ayırın.");
    chunks[0].endPage = count;
  }
  const token = await accessToken();
  const pages = new Map<number, string>();
  for (const chunk of chunks) {
    if (chunk.data.length > 40 * 1024 * 1024)
      throw Error("Document AI için bölüm boyutu 40 MiB sınırını aşıyor.");
    const url = "https://" + match[1] + "-documentai.googleapis.com/v1/" + processor + ":process";
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        rawDocument: { mimeType: mime, content: chunk.data.toString("base64") },
      }),
      signal: AbortSignal.timeout(100000),
    });
    if (!res.ok) throw Error("Google Document AI isteği başarısız (" + res.status + ").");
    const { document } = await res.json();
    const chars = Array.from<string>(document?.text || "");
    const block: CloudPage[] = document?.pages || [];
    if (block.length !== chunk.endPage - chunk.startPage + 1)
      throw Error("Document AI yanıtında sayfa eksik.");
    for (const [i, page] of block.entries()) {
      if (page.pageNumber !== i + 1) throw Error("Document AI sayfa sırası doğrulanamadı.");
      const text = (page.layout?.textAnchor?.textSegments || [])
        .map((seg) => chars.slice(Number(seg.startIndex || 0), Number(seg.endIndex)).join(""))
        .join("")
        .trim();
      if (!text) throw Error("Document AI sayfa " + (chunk.startPage + i) + " metnini okuyamadı.");
      pages.set(chunk.startPage + i, text);
    }
  }
  return {
    text: formatPdfOcrPages(pages),
    pageCount: pages.size,
    method: "document_ai",
    modelUsed: "Google Document AI · Enterprise OCR",
    usedAI: true,
  };
}
