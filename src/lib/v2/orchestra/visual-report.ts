import type { SourcePacket } from "./source-packet";
export const visualReportFormat =
  "Raporun sonuna '## Görsel bulgular' ve '## Metin ve görsel çelişkileri' bölümlerini ekle. Her bulguyu veya çelişkiyi tek satıra yaz. Satır [dosya adı, s. N] ile başlamalıdır. Word/UDF ekinde [dosya adı, gömülü ek adı] kullan. Her gönderilen görsel dosya için görülebileni veya okunamayanı belirt. Çelişki yoksa 'Çelişki görülmedi.' yaz.";

export function visualReportErrors(report: string, packet: SourcePacket) {
  if (!packet.files.length) return [];
  const sections = report.split(/^#{1,6}\s+/m);
  const findings = sections.find((s) => /^görsel bulgular\s*\n/i.test(s.trimStart()));
  const conflicts = sections.find((s) => /^metin ve görsel çelişkileri\s*\n/i.test(s.trimStart()));
  if (!findings || !conflicts)
    return ["Görsel bulgular veya metin ve görsel çelişkileri bölümü eksik."];
  const matched = new Set<string>(),
    errors = new Set<string>();
  function validate(line: string) {
    const cleaned = line
      .trim()
      .replace(/^[-*]\s*/, "")
      .replace(/^\d+[.)]\s*/, "");
    for (const file of packet.files) {
      const prefix = "[" + file.fileName + ",";
      if (!cleaned.startsWith(prefix)) continue;
      const end = cleaned.indexOf("]", prefix.length);
      if (end < 0 || !cleaned.slice(end + 1).trim()) continue;
      const locator = cleaned.slice(prefix.length, end).trim();
      const n = /^s\.\s*(\d+)$/i.exec(locator);
      if (
        file.embeddedName ? locator === file.embeddedName : n && file.pages?.includes(Number(n[1]))
      ) {
        matched.add(file.fileName);
        return;
      }
    }
    errors.add("Görsel bulgunun dosya ve sayfa/ek atfı eksik veya gönderilen kapsamın dışında.");
  }
  const lines = (s: string) =>
    s
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .filter((l) => l.trim());
  lines(findings).forEach(validate);
  const conflictLines = lines(conflicts);
  if (!conflictLines.length) errors.add("Metin ve görsel çelişkileri değerlendirilmemiş.");
  for (const l of conflictLines)
    if (!/^[-*\s]*çelişki (?:yok|görülmedi|saptanmadı|tespit edilmedi|bulunmadı)[.!\s]*$/iu.test(l))
      validate(l);
  for (const name of new Set(packet.files.map((f) => f.fileName)))
    if (!matched.has(name)) errors.add(name + " için geçerli görsel kaynak gösterilmedi.");
  return [...errors];
}
