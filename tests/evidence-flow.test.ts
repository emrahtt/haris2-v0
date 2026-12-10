import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { extractFromFile } from "../src/lib/v2/ingest/extract";
import { documentAiOcr } from "../src/lib/v2/ingest/document-ai";
import {
  FILE_LIMIT,
  fileMime,
  validateFile,
  parsePageSelection,
} from "../src/lib/v2/ingest/options";
import { suggestVisualPages } from "../src/lib/v2/ingest/visual-pages";
import { buildSourcePacket, providerContent } from "../src/lib/v2/orchestra/source-packet";
import { visualReportErrors } from "../src/lib/v2/orchestra/visual-report";
import { callEvidenceModel } from "../src/lib/v2/providers/evidence-call";
import type { ModelInfo } from "../src/lib/v2/providers";
import type { VaultDocument } from "../src/lib/v2/state/workspace-state";

const sample = (ext: string) => readFile("public/haris-samples/deneme." + ext);
function doc(ext: string, metadata: Partial<VaultDocument> = {}): VaultDocument {
  const filename = "deneme." + ext;
  return {
    id: "00000000-0000-4000-8000-000000000001",
    filename,
    mimeType: fileMime(filename, ""),
    sizeBytes: 100,
    uploadedAt: "",
    status: "ready",
    ...metadata,
  };
}
const pdfText =
  "--- SAYFA 1 ---\n\nKurgusal metin kartta üç daire bildirir.\n\n--- SAYFA 2 ---\n\nKurgusal şekil kartı gösterir.";

test("50 MiB sınırı 20 MiB üstüne izin verir, bir bayt fazlasını açıkça reddeder", () => {
  for (const size of [20 * 1024 ** 2 + 1, FILE_LIMIT])
    assert.doesNotThrow(() => validateFile({ name: "örnek.pdf", size }));
  assert.throws(() => validateFile({ name: "örnek.pdf", size: FILE_LIMIT + 1 }), /50 MiB/);
  assert.deepEqual(parsePageSelection("5, 1-3,2", 5), [1, 2, 3, 5]);
  assert.throws(() => parsePageSelection("1,101", 100));
});
test("Metin 100.000 karakteri aşar, 100 sayfanın tamamı ve son işareti pakete ulaşır", async () => {
  const text =
    Array.from(
      { length: 100 },
      (_, i) => "--- SAYFA " + (i + 1) + " ---\n\n" + "Kurgusal kanıt ".repeat(120),
    ).join("\n\n") + "SON-100";
  const packet = await buildSourcePacket(
    "a",
    "u",
    [doc("pdf", { extractedText: text, fullTextStored: true, pageCount: 100 })],
    { evidenceMode: "text" },
  );
  assert.ok(packet.text.length > 100_000);
  assert.ok(packet.text.endsWith("SON-100"));
  assert.match(packet.coverage[0], /s\. 1[–-]100/);
  await assert.rejects(
    () => buildSourcePacket("a", "u", [doc("txt", { extractedText: "x".repeat(100_000) })], {}),
    /yeniden okuyun/,
  );
});
test("Karma mod fiziksel PDF sayfa 2 ile iki sayfanın metnini aynı isteğe yerleştirir", async () => {
  const pdf = await sample("pdf");
  assert.deepEqual(await suggestVisualPages(pdf, pdfText), [2]);
  const packet = await buildSourcePacket(
    "a",
    "u",
    [
      doc("pdf", {
        pageCount: 2,
        extractedText: pdfText,
        fullTextStored: true,
        visualFile: true,
        visualPages: [2],
      }),
    ],
    { evidenceMode: "visuals" },
    async () => pdf,
  );
  assert.ok(packet.text.endsWith(pdfText));
  assert.equal(packet.files.length, 1);
  assert.match(packet.files[0].label, /sayfalar 2/);
  assert.equal(
    (await PDFDocument.load(Buffer.from(packet.files[0].data, "base64"))).getPageCount(),
    1,
  );
  assert.match(packet.coverage[0], /metin s\. 1[–-]2; PDF s\. 2/);
  const excluded = await buildSourcePacket(
    "a",
    "u",
    [
      doc("pdf", {
        pageCount: 2,
        extractedText: pdfText,
        fullTextStored: true,
        visualFile: false,
        visualPages: [2],
      }),
    ],
    { evidenceMode: "visuals" },
    async () => {
      throw Error("unexpected load");
    },
  );
  assert.equal(excluded.files.length, 0);
  const report =
    "## Görsel bulgular\n- [deneme.pdf, s. 2] İki daire.\n## Metin ve görsel çelişkileri\n- [deneme.pdf, s. 2] Metin üç, görsel iki daire gösterir.";
  assert.deepEqual(visualReportErrors(report, packet), []);
  assert.ok(visualReportErrors(report.replaceAll("s. 2", "s. 1"), packet).length);
  assert.ok(visualReportErrors(report.split("## Metin")[0], packet).length);
});
test("Asıl evrak PDF ve JPEG baytlarını korur, iki TIFF sayfası iki ayrı görseldir", async () => {
  for (const [ext, n] of [
    ["pdf", 1],
    ["jpg", 1],
    ["tiff", 2],
  ] as const) {
    const buffer = await sample(ext);
    const packet = await buildSourcePacket(
      "a",
      "u",
      [doc(ext)],
      { evidenceMode: "originals" },
      async () => buffer,
    );
    assert.equal(packet.files.length, n);
    assert.equal(packet.text, "");
    if (ext !== "tiff") assert.deepEqual(Buffer.from(packet.files[0].data, "base64"), buffer);
    else {
      assert.equal((await sharp(buffer).metadata()).pages, 2);
      assert.notEqual(packet.files[0].data, packet.files[1].data);
      assert.match(packet.coverage[0], /1[–-]2/);
    }
  }
});
test("TXT, DOCX, UDF ve PDF örnekleri gerçekten açılır, Word görseli ve sayfa belirsizliği korunur", async () => {
  for (const ext of ["txt", "docx", "udf", "pdf"]) {
    const buffer = await sample(ext);
    const file = doc(ext);
    const read = await extractFromFile(file.filename, file.mimeType, buffer, "fast");
    assert.ok(read.text.length > 15, ext + " " + (read.userMessage || ""));
    assert.equal(read.usedAI, false);
    const packet = await buildSourcePacket(
      "a",
      "u",
      [{ ...file, fullTextStored: true, extractedText: read.text, pageCount: read.pageCount }],
      { evidenceMode: "originals" },
      async () => buffer,
    );
    if (ext === "docx") {
      assert.equal(packet.files.length, 1);
      assert.match(packet.coverage[0], /sayfa düzeni aktarılmadı/);
    }
    if (ext === "udf" || ext === "txt") assert.match(packet.text, new RegExp(ext + "-01", "i"));
  }
});
test("Birleşik çağrı her sağlayıcıya tek POST gönderir; kesik veya reddedilen yanıtta teslim üretmez", async (t) => {
  const packet = {
    text: "Kurgusal metin",
    coverage: ["deneme.jpg - görsel s. 1"],
    files: [
      {
        fileName: "deneme.jpg",
        mime: "image/jpeg",
        label: "s. 1",
        data: (await sample("jpg")).toString("base64"),
      },
    ],
  };
  const originalOpen = process.env.OPENAI_API_KEY,
    originalAnthropic = process.env.ANTHROPIC_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic";
  process.env.ANTHROPIC_API_KEY = "synthetic";
  t.after(() => {
    for (const [k, v] of [
      ["OPENAI_API_KEY", originalOpen],
      ["ANTHROPIC_API_KEY", originalAnthropic],
    ])
      if (v === undefined) delete process.env[k!];
      else process.env[k!] = v;
  });
  for (const provider of ["openai", "anthropic"] as const) {
    const info = {
      provider,
      modelId: "synthetic",
      costPer1MInput: 0,
      costPer1MOutput: 0,
    } as ModelInfo;
    const blocks = providerContent(provider, packet, "kısa", true);
    assert.ok(blocks.some((b) => b.type === (provider === "openai" ? "image_url" : "image")));
    if (provider === "anthropic") assert.ok(blocks.some((b) => b.cache_control));
    let status = 200,
      cut = false,
      calls = 0;
    const stub = t.mock.method(
      globalThis,
      "fetch",
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        calls++;
        const body = JSON.parse(String(init?.body));
        assert.match(JSON.stringify(body), /çelişki/);
        assert.match(JSON.stringify(body), /Kurgusal metin/);
        return Response.json(
          provider === "openai"
            ? {
                choices: [
                  { finish_reason: cut ? "length" : "stop", message: { content: "B-07, iki." } },
                ],
              }
            : {
                stop_reason: cut ? "max_tokens" : "end_turn",
                content: [{ type: "text", text: "B-07, iki." }],
              },
          { status },
        );
      },
    );
    const result = await callEvidenceModel(info, "Talimat", "Sayı?", packet, 64, true);
    assert.equal(calls, 1);
    assert.deepEqual(result.rawResponse.sourceDelivery.accepted, packet.coverage);
    cut = true;
    await assert.rejects(() => callEvidenceModel(info, "", "", packet, 64), /tamamlanmadı/);
    status = 413;
    await assert.rejects(() => callEvidenceModel(info, "", "", packet, 64), /413/);
    stub.mock.restore();
  }
});
test("Document AI 16 sayfayı 15+1 gönderir, sırası bozuk veya eksik sayfada durur", async (t) => {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 16; i++) pdf.addPage();
  const bytes = Buffer.from(await pdf.save());
  const keys = ["GOOGLE_DOCUMENT_AI_PROCESSOR", "GOOGLE_DOCUMENT_AI_ACCESS_TOKEN"] as const;
  const previous = keys.map((k) => process.env[k]);
  process.env[keys[0]] = "projects/example/locations/eu/processors/synthetic";
  process.env[keys[1]] = "test-only";
  t.after(() =>
    keys.forEach((k, i) => {
      if (previous[i] === undefined) delete process.env[k];
      else process.env[k] = previous[i];
    }),
  );
  const counts: number[] = [];
  let incomplete = false;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.ok(String(url).startsWith("https://eu-documentai.googleapis.com/"));
    const req = JSON.parse(String(init?.body));
    const n = (
      await PDFDocument.load(Buffer.from(req.rawDocument.content, "base64"))
    ).getPageCount();
    counts.push(n);
    const pages = Array.from({ length: incomplete ? n - 1 : n }, (_, i) => ({
      pageNumber: i + 1,
      layout: {
        textAnchor: { textSegments: [{ startIndex: String(i), endIndex: String(i + 1) }] },
      },
    }));
    return Response.json({ document: { text: "ş".repeat(n), pages } });
  });
  const success = await documentAiOcr(bytes, "application/pdf");
  assert.equal(success.pageCount, 16);
  assert.deepEqual(counts, [15, 1]);
  assert.match(success.text, /SAYFA 16/);
  incomplete = true;
  await assert.rejects(() => documentAiOcr(bytes, "application/pdf"), /eksik/);
});

test("Asıl DOCX ve Word görseli OpenAI Responses modeline tek istekte gider", async (t) => {
  const data = await sample("docx");
  const packet = await buildSourcePacket(
    "a",
    "u",
    [doc("docx", { extractedText: "Yerel-kopya-01", fullTextStored: true })],
    { evidenceMode: "originals" },
    async () => data,
  );
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic";
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (target: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    assert.equal(target, "https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.store, false);
    const parts = body.input[0].content as {
      type: string;
      filename?: string;
      file_data?: string;
    }[];
    const word = parts.find((p) => p.type === "input_file");
    assert.equal(word?.filename, "deneme.docx");
    assert.deepEqual(Buffer.from(word!.file_data!.split(",")[1], "base64"), data);
    assert.ok(parts.some((p) => p.type === "input_image"));
    assert.ok(!JSON.stringify(body).includes("Yerel-kopya-01"));
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: "Kurgusal yanıt" }] }],
    });
  });
  const result = await callEvidenceModel(
    { provider: "openai", modelId: "test", costPer1MInput: 0, costPer1MOutput: 0 } as ModelInfo,
    "",
    "Kısa",
    packet,
    100,
  );
  assert.equal(calls, 1);
  assert.match(result.rawResponse.sourceDelivery.accepted[0], /asıl DOCX/);
});
