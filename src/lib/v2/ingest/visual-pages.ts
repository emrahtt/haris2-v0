import { PDFDocument, PDFName, PDFDict } from "pdf-lib";
import { readPdfOcrPages } from "./pdf-coverage";

export async function suggestVisualPages(data: Buffer, text: string) {
  const pdf = await PDFDocument.load(data);
  const pages = pdf.getPages();
  const sections = readPdfOcrPages(text, 1, pages.length);
  return pages.flatMap((page, i) => {
    const resources = page.node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    const graphic = (resources?.keys().length ?? 0) > 0;
    const caption =
      /fotoğraf|görsel|kroki|şekil|grafik|tablo|kaşe|el yazısı|diagram|figure|photograph/i.test(
        sections.get(i + 1) || "",
      );
    return graphic || caption ? [i + 1] : [];
  });
}
