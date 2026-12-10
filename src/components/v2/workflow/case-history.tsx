"use client";
import { useState } from "react";
import { jsonReply } from "@/lib/v2/ingest/upload-client";
type Step = {
  step: number;
  parent_step: number | null;
  continued_from: number | null;
  label: string;
  created_at: string;
};
type Preview = {
  workspace: { title: string; current_round: number };
  documents: { filename: string; status: string }[];
  outputs: { agent: string; round: number; content: string }[];
  petition?: string;
};
export function CaseHistory({ id, busy }: { id: string; busy: boolean }) {
  const [steps, setSteps] = useState<Step[]>([]),
    [at, select] = useState<number>(),
    [view, show] = useState<Preview>(),
    [message, notify] = useState(""),
    [loading, wait] = useState(false),
    [more, canLoad] = useState(false);
  const url = "/api/v2/workspaces/" + id + "/history";
  async function list(older = false) {
    wait(true);
    notify("");
    try {
      const { steps: rows } = await jsonReply(
        await fetch(url + (older ? "?before=" + steps.at(-1)?.step : ""), { cache: "no-store" }),
      );
      setSteps(older ? [...steps, ...rows] : rows);
      canLoad(rows.length === 50);
      if (!older) {
        select(undefined);
        show(undefined);
      }
    } catch (e) {
      notify(String(e));
    } finally {
      wait(false);
    }
  }
  async function preview(step: number) {
    wait(true);
    notify("");
    show(undefined);
    select(step);
    try {
      show(await jsonReply(await fetch(url + "?step=" + step, { cache: "no-store" })));
    } catch (e) {
      notify(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="border-b border-white/10 px-5 py-2"
      onToggle={(e) => {
        if (e.currentTarget.open) void list();
      }}
    >
      <summary className="cursor-pointer font-medium text-sm">Adım geçmişi ve sürümler</summary>
      <div className="max-h-[50vh] overflow-auto my-3 space-y-3 text-sm">
        <p>
          Bir adımı açıp inceleyin. Buradan devam ederseniz yeni bir sürüm kaydedilir. Eski sürümler
          listede kalır.
        </p>
        <button disabled={loading} onClick={() => void list()} className="underline">
          Geçmişi yenile
        </button>
        <ul>
          {steps.map((s) => (
            <li key={s.step}>
              <button
                disabled={loading}
                onClick={() => preview(s.step)}
                className={s.step === at ? "text-[#C9A961]" : "text-slate-300"}
              >
                #{s.step} · {s.label} · {new Date(s.created_at).toLocaleString("tr-TR")}
                {s.continued_from
                  ? " · #" + s.continued_from + " üzerinden yeni sürüm"
                  : s.parent_step
                    ? " · önceki #" + s.parent_step
                    : ""}
                {s === steps[0] ? " · son kayıt" : ""}
              </button>
            </li>
          ))}
        </ul>
        {more && (
          <button onClick={() => list(true)} disabled={loading}>
            Daha eski adımlar
          </button>
        )}
        {view && (
          <section className="rounded border border-white/20 p-3">
            <strong>
              #{at} · {view.workspace.title} · Tur {view.workspace.current_round}
            </strong>
            <ul>
              {view.documents.map((d, i) => (
                <li key={i}>
                  {d.filename} · {d.status}
                </li>
              ))}
            </ul>
            {view.outputs.map((o, i) => (
              <details key={i}>
                <summary>
                  {o.agent} · Tur {o.round}
                </summary>
                <p className="whitespace-pre-wrap">{o.content}</p>
              </details>
            ))}
            {view.petition && (
              <details>
                <summary>Bu adımdaki dilekçe</summary>
                <p className="whitespace-pre-wrap">{view.petition}</p>
              </details>
            )}
            <div className="flex gap-4 mt-3">
              <button
                onClick={() => {
                  show(undefined);
                  select(undefined);
                }}
              >
                Son duruma dön
              </button>
              <button
                disabled={busy || loading}
                className="bg-[#C9A961] text-slate-950 rounded px-3 py-1"
                onClick={async () => {
                  wait(true);
                  try {
                    await jsonReply(
                      await fetch(url, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ step: at, head: steps[0].step }),
                      }),
                    );
                    window.location.reload();
                  } catch (e) {
                    notify(String(e));
                    wait(false);
                  }
                }}
              >
                Bu adımdan yeni sürümle devam et
              </button>
            </div>
          </section>
        )}
        {message && (
          <p role="alert" className="text-amber-200">
            {message}
          </p>
        )}
      </div>
    </details>
  );
}
