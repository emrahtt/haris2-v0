// Run after next build. The only model endpoint used by this test is the loopback server.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const provider = createServer();
const calls = [];
provider.on("request", async (req, res) => {
  const chunks = [];
  for await (const part of req) chunks.push(part);
  const data = JSON.parse(Buffer.concat(chunks).toString());
  const user = data.messages.at(-1).content;
  const prompt = Array.isArray(user)
    ? user.filter((x) => x.type === "text").at(-1)?.text || ""
    : user;
  const files = Array.isArray(user)
    ? user.filter((x) => ["image", "document"].includes(x.type))
    : [];
  if (files.length) calls.push(files.map((f) => f.type));
  let answer =
    "Kurgusal uzman görüşü. Metinde üç daire belirtiliyor. [deneme.jpg, s. 1] Kartta iki daire var.";
  if (prompt.includes("ZORUNLU: Belge/kanun"))
    answer = JSON.stringify({
      paragraphs: [],
      summary: { kalite_skoru: 91, evidenceCompleteness: 1, criticalIssues: [] },
    });
  else if (prompt.includes("NİHAİ DİLEKÇE SENTEZİ")) {
    const word =
      Array.isArray(user) &&
      user
        .find((x) => x.text?.includes("deneme.docx") && x.text.includes("word/media/"))
        ?.text.match(/word\/media\/[^\s]+/)?.[0];
    answer =
      "Kurgusal rapor.\n## Görsel bulgular\n[deneme.pdf, s. 2] Kartta iki daire.\n[deneme.jpg, s. 1] İki daire.\n[deneme.tiff, s. 2] Bir daire.\n[deneme.docx, " +
      word +
      "] İki daire.\n## Metin ve görsel çelişkileri\n[deneme.jpg, s. 1] Metin üç, görsel iki daire gösterir.";
  } else if (prompt.includes("kartSorusu"))
    answer = JSON.stringify({ kartSorusu: { value: "Sentetik kart", confidence: "high" } });
  else if (!files.length)
    answer = JSON.stringify({
      category: "diğer",
      summary: "Sentetik kart.",
      parties: [],
      keywords: [],
      entities: [],
      facts: [],
    });
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      model: "sentetik-yanit-surumu",
      stop_reason: "end_turn",
      content: [{ type: "text", text: answer }],
      usage: { input_tokens: 10, output_tokens: 8 },
    }),
  );
});
await new Promise((r) => provider.listen(0, "127.0.0.1", r));
const portServer = createServer();
await new Promise((r) => portServer.listen(0, "127.0.0.1", r));
const port = portServer.address().port;
await new Promise((r) => portServer.close(r));
const app = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
  {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: "C.UTF-8",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SUPABASE_URL: "",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      ANTHROPIC_API_KEY: "synthetic-loopback",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + provider.address().port,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "";
app.stdout.on("data", (v) => (log = (log + v).slice(-4500)));
app.stderr.on("data", (v) => (log = (log + v).slice(-4500)));
const url = "http://127.0.0.1:" + port;
let cookie = "";
function appFetch(target, options = {}) {
  const headers = new Headers(options.headers);
  if (cookie) headers.set("Cookie", cookie);
  return fetch(target, { ...options, headers });
}
async function request(route, body, method) {
  const r = await appFetch(
    url + route,
    body === undefined
      ? {}
      : {
          method: method || "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const raw = await r.text();
  assert.ok(r.ok, route + " " + r.status + " " + raw.slice(0, 250));
  return JSON.parse(raw);
}
try {
  let online = false;
  for (let i = 0; i < 120; i++) {
    try {
      const r = await appFetch(url + "/api/v2/reading-options");
      online = r.ok;
      if (online) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.ok(online, "Next server reachable");
  const loginUrl = url + "/login?next=%2Fv2%2Fworkspaces%2Fnew";
  const loginHtml = await (await appFetch(loginUrl)).text();
  const action = loginHtml.match(/name="(\$ACTION_ID_[a-f0-9]+)"/i)?.[1];
  assert.ok(action, "Demo login form");
  const credentials = new FormData();
  credentials.set(action, "");
  credentials.set("email", "synthetic@example.invalid");
  credentials.set("password", "local-synthetic-password");
  credentials.set("next", "/v2/workspaces/new");
  const signedIn = await appFetch(loginUrl, {
    method: "POST",
    body: credentials,
    headers: { Origin: url },
    redirect: "manual",
  });
  assert.ok([302, 303, 307].includes(signedIn.status), "Demo login HTTP " + signedIn.status);
  cookie = signedIn.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  assert.ok(cookie, "Demo session");
  const newPage = await appFetch(url + "/v2/workspaces/new");
  assert.ok(newPage.ok);
  assert.ok(
    (await newPage.text()).includes("Deneme dosyaları ile test"),
    "Test set shown in new case form",
  );
  const id = randomUUID(),
    path = "/api/v2/workspaces/" + id;
  const draft = {
    id,
    title: "Sentetik HTTP denemesi",
    preferences: { testRun: true, evidenceMode: "originals" },
  };
  assert.equal((await request("/api/v2/workspaces", draft)).workspace.id, id);
  assert.equal((await request("/api/v2/workspaces", draft)).workspace.id, id);
  const names = ["txt", "pdf", "jpg", "docx", "udf", "tiff"];
  for (const ext of names) {
    const name = "deneme." + ext,
      served = await appFetch(url + "/haris-samples/" + name);
    assert.ok(served.ok, name);
    const buffer = Buffer.from(await served.arrayBuffer());
    assert.deepEqual(buffer, await readFile("public/haris-samples/" + name));
    const form = new FormData();
    form.append("files", new Blob([buffer]), name);
    form.append("extractionMethod", "fast");
    const result = await appFetch(url + path + "/documents", { method: "POST", body: form });
    assert.equal(result.status, 201, ext + " " + (await result.text()).slice(0, 220));
  }
  let state = await request(path);
  assert.equal(state.documents.length, 6);
  assert.ok(state.documents.every((d) => d.status === "ready" && d.storageReceipt === "demo"));
  const textDoc = state.documents.find(d => d.filename === "deneme.txt");
  assert.ok(textDoc.modelActivity.some(a => a.operation === "Evrak okuma" && a.modelSource === "local"));
  assert.ok(textDoc.modelActivity.some(a => a.operation === "Belge sınıflandırma" && a.model === "sentetik-yanit-surumu"));
  const chat = await request(path + "/chat", { content: "Sentetik kartı kısaca açıkla." });
  assert.equal(chat.sourceDelivery.model, "sentetik-yanit-surumu");
  assert.equal((await request(path)).agentMessages.find(m => m.id === chat.messageId).sourceDelivery.modelSource, "response");
  const table = await request(path + "/tabular", { columns: [{ id: "kartSorusu", question: "Kartta ne var?" }] });
  assert.equal(table.review.deliveries.length, 6);
  assert.ok((await request(path + "/tabular")).review.deliveries.every(d => d.model === "sentetik-yanit-surumu"));
  calls.length = 0;
  await request(path, { preferences: { checkpointMode: "always_ask" } }, "PATCH");
  async function run(endpoint, body) {
    const r = await appFetch(url + path + endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok(r.ok, "Analiz HTTP " + r.status);
    const raw = await r.text();
    return raw
      .split("\n")
      .filter((x) => x.startsWith("data: "))
      .map((x) => JSON.parse(x.slice(6)));
  }
  const first = await run("/orchestrate", {});
  assert.ok(
    !first.some((x) => x.type === "error"),
    JSON.stringify(first.filter((x) => x.type === "error")),
  );
  const checkpoint = first.find((x) => x.type === "checkpoint")?.checkpoint;
  assert.ok(checkpoint, "First checkpoint");
  state = await request(path);
  assert.equal(state.workspace.preferences.pendingCheckpoint.id, checkpoint.id);
  assert.equal(state.workspace.orchestration_status, "paused_for_user");
  const second = await run("/orchestrate/resume", {
    checkpointId: checkpoint.id,
    choice: "Kurgusal teste devam.",
  });
  assert.ok(
    second.some((x) => x.type === "completed"),
    JSON.stringify(second.filter((x) => x.type === "error")),
  );
  state = await request(path);
  assert.equal(state.workspace.orchestration_status, "completed");
  const delivered = state.agentOutputs.filter((o) => o.rawResponse?.sourceDelivery);
  assert.ok(delivered.length >= 3);
  assert.ok(delivered.every(o => o.rawResponse.sourceDelivery.model === "sentetik-yanit-surumu"));
  assert.ok(delivered.some(o => o.rawResponse.sourceDelivery.operation === "Dilekçe taslağı"));
  assert.ok(delivered.some(o => o.rawResponse.sourceDelivery.operation === "Kalite kontrolü 1"));
  assert.ok(delivered.every((o) => o.rawResponse.sourceDelivery.accepted.length === 6));
  assert.ok(calls.length && calls.every((files) => files.includes("document") && files.includes("image")));
  assert.ok(delivered.every(o => o.rawResponse.sourceDelivery.modelSource === "response"));
  assert.ok(
    second.some((e) => e.type === "delivery_gate" && e.gate.status === "approved"),
    JSON.stringify(second.filter((e) => e.type === "delivery_gate")),
  );
  assert.ok(state.petition?.markdown.includes("çelişkileri"));
  const target = state.documents.find((d) => d.filename === "deneme.txt");
  const preview = await request(path + "?view=display");
  assert.equal(
    preview.documents.find((d) => d.id === target.id).extractedLength,
    target.extractedText.length,
  );
  const savedText = await appFetch(url + path + "/documents?docId=" + target.id);
  assert.ok(savedText.ok);
  assert.equal(await savedText.text(), target.extractedText);
  const v = await request(path + "/petition/versions", {
    markdown: "Kurgusal düzenleme sürümü.",
    baseVersion: state.petition.version,
  });
  const stale = await appFetch(url + path + "/petition/versions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ markdown: "Kurgusal eski sürüm.", baseVersion: state.petition.version }),
  });
  assert.equal(stale.status, 409);
  assert.equal((await request(path)).petition.version, v.version);
  console.log(
    "HTTP smoke passed · 6 sample downloads and uploads · unique case · saved checkpoint and resume · same-call document/image delivery · visual citations · stale edit rejected",
  );
} catch (e) {
  console.error(e.message);
  console.error(log);
  process.exitCode = 1;
} finally {
  app.kill();
  await Promise.race([
    once(app, "exit"),
    new Promise((r) => {
      const timer = setTimeout(r, 2500);
      timer.unref();
    }),
  ]);
  provider.closeAllConnections();
  await new Promise((r) => provider.close(r));
}
