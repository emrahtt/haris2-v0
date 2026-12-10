"use client";
import { useState } from "react";
import type { VaultDocument } from "@/lib/v2/state/workspace-state";
import { jsonReply } from "@/lib/v2/ingest/upload-client";
export function VisualSelection({
  doc,
  caseId,
  onSave,
}: {
  doc: VaultDocument;
  caseId: string;
  onSave: (d: VaultDocument) => void;
}) {
  const office = /\.(docx|udf)$/i.test(doc.filename);
  const suggested =
    doc.recommendedVisualPages ??
    (doc.mimeType.startsWith("image/")
      ? Array.from({ length: doc.pageCount || 1 }, (_, i) => i + 1)
      : []);
  const [pages, setPages] = useState((doc.visualPages ?? suggested).join(","));
  const [include, setInclude] = useState(doc.visualFile ?? (office || suggested.length > 0));
  const [message, setMessage] = useState("");
  if (!office && !doc.mimeType.startsWith("image/") && doc.mimeType !== "application/pdf")
    return null;
  return (
    <form
      className="my-2 flex flex-wrap items-center gap-3 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        setMessage("");
        try {
          const data = await jsonReply(
            await fetch("/api/v2/workspaces/" + caseId + "/documents?docId=" + doc.id, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "visual", pages, include }),
            }),
          );
          onSave({ ...doc, ...data });
          setMessage("Kaydedildi.");
        } catch (err) {
          setMessage(String(err));
        }
      }}
    >
      <label>
        <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} />{" "}
        {doc.filename}
      </label>
      {!office && (
        <label>
          Sayfalar{" "}
          <input
            aria-label={doc.filename + " sayfaları"}
            className="rounded bg-slate-900 px-2 py-1"
            placeholder="Boş = tümü · ör. 1,3-5"
            value={pages}
            onChange={(e) => setPages(e.target.value)}
          />
        </label>
      )}
      <button className="underline" type="submit">
        Kaydet
      </button>
      <span role="status">{message}</span>
    </form>
  );
}
