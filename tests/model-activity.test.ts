import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryOf, identifyModel, modelLabel, type ModelActivity } from "../src/lib/v2/providers/model-receipt";
import { recordReply, withModelActivity } from "../src/lib/v2/providers/record-activity";
import { classifyDocument } from "../src/lib/v2/ingest/classify";

test("sağlayıcı sürümü, istek adı ve önceki kayıt ayırt edilir", () => {
  assert.deepEqual(identifyModel({ modelVersion: "sentetik-v2" }, "takma-ad"), { model: "sentetik-v2", modelSource: "response" });
  const requested = identifyModel({}, "takma-ad");
  assert.match(modelLabel(requested), /istekteki/);
  assert.equal(deliveryOf({ response: { model: "sentetik-v1" }, sourceDelivery: { model: "takma-ad", accepted: [] } })?.model, "sentetik-v1");
  assert.equal(deliveryOf({}), undefined);
});

test("eşzamanlı evrakların modelleri ayrı kalır, sayfalarda tekrarlanan model bir kez görünür", async () => {
  const a: ModelActivity[] = [], b: ModelActivity[] = [];
  await Promise.all([withModelActivity(a, async () => {
    await new Promise(resolve => setTimeout(resolve, 2));
    recordReply("Evrak okuma", { model: "sentetik-A" }, "A");
    recordReply("Evrak okuma", { model: "sentetik-A" }, "A");
    recordReply("Evrak okuma", { model: "sentetik-yedek" }, "yedek");
  }), withModelActivity(b, async () => {
    await classifyDocument("deneme.txt", "Kısa metin");
  })]);
  assert.deepEqual(a.map(e => e.model), ["sentetik-A", "sentetik-yedek"]);
  assert.deepEqual(b, [{ operation: "Belge sınıflandırma", model: "Dosya adı kuralları", modelSource: "local" }]);
});
