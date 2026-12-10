import { test } from "node:test";
import assert from "node:assert/strict";

test("21 MiB doğrudan imzalı Supabase alanına gider; tekrar denemede yüklenmiş dosya atlanır", async (t) => {
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL,
    originalKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:19889";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "synthetic-test-only";
  t.after(() => {
    for (const [k, v] of [
      ["NEXT_PUBLIC_SUPABASE_URL", originalUrl],
      ["NEXT_PUBLIC_SUPABASE_ANON_KEY", originalKey],
    ])
      if (v === undefined) delete process.env[k!];
      else process.env[k!] = v;
  });
  const { uploadCaseFile } = await import("../src/lib/v2/ingest/upload-client");
  const actions: string[] = [];
  const file = new File([new Uint8Array(21 * 1024 * 1024)], "deneme.pdf", {
    type: "application/pdf",
  });
  let stored = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/v2/")) {
      assert.ok(typeof init?.body === "string" && init.body.length < 500);
      const body = JSON.parse(init.body);
      actions.push(body.action);
      return Response.json(
        body.action === "prepare"
          ? stored
            ? { stored: true }
            : { path: "u/c/d.pdf", token: "synthetic" }
          : { status: "ready" },
      );
    }
    assert.ok(
      url.startsWith("http://127.0.0.1:19889/storage/v1/object/upload/sign/workspace-documents/"),
      url,
    );
    assert.equal(init?.method, "PUT");
    const uploaded = init.body instanceof FormData ? init.body.get("") : init.body;
    assert.ok(uploaded instanceof Blob);
    assert.equal(uploaded.size, file.size);
    stored = true;
    actions.push("storage");
    return Response.json({ Key: "workspace-documents/u/c/d.pdf" });
  });
  const stages: string[] = [];
  await uploadCaseFile("c", "d", file, "fast", stage => stages.push(stage));
  await uploadCaseFile("c", "d", file, "fast", stage => stages.push(stage));
  assert.deepEqual(stages, ["uploading", "stored", "stored"]);
  assert.deepEqual(actions, ["prepare", "storage", "finish", "prepare", "finish"]);
});
