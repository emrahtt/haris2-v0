import type { AgentMessage, AgentOutput, VaultDocument } from "@/lib/v2/state/workspace-state";
import { AGENTS } from "@/lib/v2/orchestra/agents";
import { deliveryOf, modelLabel } from "@/lib/v2/providers/model-receipt";

interface Row {
  operation: string;
  context: string;
  result: string;
  accepted?: string[];
}

export function ModelHistory({ documents, outputs, messages }: {
  documents: VaultDocument[];
  outputs: AgentOutput[];
  messages: AgentMessage[];
}) {
  const rows: Row[] = [];
  for (const doc of documents) {
    if (doc.modelActivity?.length) {
      for (const entry of doc.modelActivity)
        rows.push({ operation: entry.operation, context: doc.filename, result: modelLabel(entry) });
    } else {
      rows.push({ operation: "Evrak okuma", context: doc.filename,
        result: doc.modelActivity === undefined && doc.modelUsed ? doc.modelUsed + " · önceki okuma kaydı"
          : doc.status === "error" ? "Okuma tamamlanamadı"
          : doc.status === "ready" ? "Model bilgisi kaydedilmemiş" : "Sonuç bekleniyor" });
    }
  }
  for (const output of outputs) {
    const receipt = deliveryOf(output.rawResponse);
    rows.push({ operation: receipt?.operation || AGENTS[output.agentId]?.displayName || output.agentId,
      context: "Tur " + output.round, accepted: receipt?.accepted,
      result: receipt ? modelLabel(receipt) : output.status === "error" ? "İşlem başarısız"
        : output.status === "done" ? "Model bilgisi kaydedilmemiş" : "Yanıt bekleniyor" });
  }
  for (const msg of messages.filter(m => m.type === "agent_chat")) {
    const receipt = msg.sourceDelivery;
    const context = new Date(msg.timestamp).toLocaleString("tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "short", timeStyle: "short" });
    rows.push({ operation: "Sohbet yanıtı", context, accepted: receipt?.accepted,
      result: receipt ? modelLabel(receipt) : "Model bilgisi kaydedilmemiş" });
    for (const entry of receipt?.activity || [])
      rows.push({ operation: entry.operation, context, result: modelLabel(entry) });
  }

  return <details className="mt-2 text-sm">
    <summary className="cursor-pointer font-medium">İşlemlerde kullanılan modeller</summary>
    {rows.length === 0 ? <p className="py-2 text-slate-400">İlk evrak veya model yanıtı burada görünecek.</p>
      : <div className="max-h-80 overflow-auto py-2">
        <table className="w-full text-left text-xs">
          <thead className="text-slate-400"><tr><th scope="col">İşlem</th><th scope="col">Evrak veya tur</th><th scope="col">Model veya yöntem</th></tr></thead>
          <tbody>{rows.map((row, i) => <tr key={i} className="border-t border-white/10 align-top">
            <td className="py-1.5 pr-2">{row.operation}</td>
            <td className="py-1.5 pr-2 break-words">{row.context}
              {!!row.accepted?.length && <details><summary className="cursor-pointer text-slate-400">Gönderilen evraklar</summary>
                <ul>{row.accepted.map((value, j) => <li key={j}>{value}</li>)}</ul></details>}
            </td>
            <td className="py-1.5 break-words">{row.result}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </details>;
}
