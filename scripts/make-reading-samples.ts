import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { Document, Packer, Paragraph, ImageRun } from "docx";
import { writeUdf } from "../src/lib/v2/udf/writer";

async function samples() {
  const dir = path.resolve("public/haris-samples");
  await mkdir(dir, { recursive: true });
  const save = (ext: string, data: Buffer | string) =>
    writeFile(path.join(dir, "deneme." + ext), data);
  const frame = async (code: string, count: number) =>
    sharp(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="380" height="132"><rect width="380" height="132" fill="white"/>' +
          '<text x="16" y="36" font-family="sans-serif" font-size="27" fill="black">' +
          code +
          "</text>" +
          Array.from(
            { length: count },
            (_, i) => '<circle cx="' + (45 + 55 * i) + '" cy="85" r="19" fill="#1e58bf"/>',
          ).join("") +
          "</svg>",
      ),
    )
      .png()
      .toBuffer();
  const first = await frame("KART-B07", 2),
    second = await frame("KART-T02", 1);
  await save(
    "txt",
    "KURGUSAL DENEME TXT-01\nB-07 kartında üç mavi daire olduğu yazılmıştır. JPG ile karşılaştırın.\nSynthetic sample. Compare the recorded count with the image.\n",
  );
  await save("jpg", await sharp(first).jpeg({ quality: 87 }).toBuffer());
  await save(
    "tiff",
    await sharp([first, second], { join: { animated: true } })
      .tiff({ compression: "lzw" })
      .toBuffer(),
  );
  const pdf = await PDFDocument.create();
  pdf.setTitle("Synthetic evidence PDF-02");
  pdf.setAuthor("HARIS");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf
    .addPage([420, 240])
    .drawText("PDF-01: The note records three circles on card B-07.", {
      x: 22,
      y: 180,
      size: 12,
      font,
    });
  const page = pdf.addPage([420, 240]);
  page.drawText("PDF-02: Card B-07. Inspect the figure.", { x: 22, y: 204, size: 12, font });
  page.drawImage(await pdf.embedPng(first), { x: 20, y: 34, width: 350, height: 122 });
  await save("pdf", Buffer.from(await pdf.save()));
  await save(
    "udf",
    await writeUdf({
      title: "Kurgusal UDF",
      author: "HARIS",
      text: "UDF-01. Örnek kontrol notu. Mor etiket iki kez sayıldı.",
    }),
  );
  const doc = new Document({
    creator: "HARIS",
    title: "Kurgusal Word örneği",
    sections: [
      {
        children: [
          new Paragraph("DOCX-01. Kurgusal karşılaştırma. Kart görseli ektedir."),
          new Paragraph({
            children: [
              new ImageRun({
                type: "png",
                data: first,
                transformation: { width: 285, height: 99 },
              }),
            ],
          }),
        ],
      },
    ],
  });
  await save("docx", await Packer.toBuffer(doc));
}
samples().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
