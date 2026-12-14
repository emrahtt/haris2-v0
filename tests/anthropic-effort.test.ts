import assert from "node:assert/strict";
import { test } from "node:test";
import { anthropicEffortConfig } from "../src/lib/v2/providers/anthropic-effort";
import { callEvidenceModel } from "../src/lib/v2/providers/evidence-call";
import { callAnthropicOptimized } from "../src/lib/v2/providers/anthropic-client";
import { modelLabel } from "../src/lib/v2/providers/model-receipt";
import { MODEL_REGISTRY } from "../src/lib/v2/providers";

test("Sonnet 5.5: beş effort seviyesi ve adaptif düşünme", () => {
  for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) {
    const config = anthropicEffortConfig("claude-sonnet-5-5", undefined, 4000, false, effort);
    assert.deepEqual(config.fields, {
      thinking: { type: "adaptive" },
      output_config: { effort },
    });
    assert.equal(config.maxTokens, ["max", "xhigh"].includes(effort) ? 16000 : 4000);
  }
  assert.equal(anthropicEffortConfig("claude-sonnet-5-5", undefined, 900, true, "max").maxTokens, 900);
  assert.deepEqual(anthropicEffortConfig("claude-sonnet-4-6", undefined, 4000).fields, {});
  assert.throws(() => anthropicEffortConfig("claude-sonnet-4-6", undefined, 4000, false, "max"), /desteklenmiyor/);
});

test("MAX isteği chat ve evrak analizi yollarından sağlayıcıya ulaşır", async (t) => {
  const original = { ...MODEL_REGISTRY.quick };
  const env = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
    HARIS_QUICK_EFFORT: process.env.HARIS_QUICK_EFFORT,
  };
  Object.assign(MODEL_REGISTRY.quick, { provider: "anthropic", modelId: "claude-sonnet-5-5" });
  Object.assign(process.env, {
    ANTHROPIC_API_KEY: "synthetic-loopback",
    ANTHROPIC_BASE_URL: "https://aiapiflow.com",
    HARIS_QUICK_EFFORT: "max",
  });
  t.after(() => {
    Object.assign(MODEL_REGISTRY.quick, original);
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const requests: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, options?: RequestInit) => {
    assert.equal(String(url), "https://aiapiflow.com/v1/messages");
    requests.push(JSON.parse(String(options?.body)));
    return Response.json({
      model: "claude-sonnet-5-5",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Kurgusal yanıt: 42." }],
      usage: { input_tokens: 20, output_tokens: 10 },
      stop_reason: "end_turn",
    });
  });
  const chat = await callAnthropicOptimized({
    role: "quick", cacheablePrefix: "Kurgusal talimat", userMessage: "21 + 21?",
    temperature: 0.3, maxTokens: 4000,
  });
  const analysis = await callEvidenceModel(
    MODEL_REGISTRY.quick, "Kurgusal talimat", "21 + 21?",
    { text: "Kurgusal belge", files: [], coverage: [] },
    900, false, false, true,
  );
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.model, "claude-sonnet-5-5");
    assert.deepEqual(request.output_config, { effort: "max" });
    assert.deepEqual(request.thinking, { type: "adaptive" });
    assert.ok(!("temperature" in request));
  }
  assert.equal(requests[0].max_tokens, 16000);
  assert.equal(requests[1].max_tokens, 900);
  assert.equal(chat.content, "Kurgusal yanıt: 42.");
  assert.equal(analysis.content, chat.content);
  assert.match(modelLabel(chat.rawResponse.sourceDelivery), /istenen seviye: MAX/);
  assert.ok("requestedEffort" in analysis.rawResponse.sourceDelivery);
  assert.equal(analysis.rawResponse.sourceDelivery.requestedEffort, "max");

  process.env.HARIS_QUICK_EFFORT = "invalid";
  await assert.rejects(() => callAnthropicOptimized({
    role: "quick", cacheablePrefix: "Kurgusal", userMessage: "test",
  }), /geçersiz seviye/);
  assert.equal(requests.length, 2);
});
