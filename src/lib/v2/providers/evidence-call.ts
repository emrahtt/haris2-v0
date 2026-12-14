import { identifyModel } from "./model-receipt";
import { anthropicEffortConfig } from "./anthropic-effort";
import type { ModelInfo } from "./index";
import {
  providerContent,
  evidenceInstructions,
  type SourcePacket,
} from "../orchestra/source-packet";

export interface CallAgentResult {
  content: string;
  tokensUsed: { input: number; output: number };
  cost: number;
  rawResponse?: unknown;
}

export async function callEvidenceModel(
  info: ModelInfo,
  system: string,
  question: string,
  packet: SourcePacket,
  maxTokens: number,
  cache = false,
  json = false,
  testRun = false,
) {
  if (info.provider === "openai" && packet.nativeWord?.length) {
    return callOpenAINativeWord(info, system, question, packet, maxTokens, json);
  }
  const blocks = providerContent(info.provider, packet, question, cache);
  const reasoning = info.provider === "anthropic"
    ? anthropicEffortConfig(info.modelId, info.role, maxTokens, testRun)
    : undefined;
  const args = [
    info.modelId,
    system + "\n" + evidenceInstructions,
    blocks,
    reasoning?.maxTokens ?? maxTokens,
    info.costPer1MInput,
    info.costPer1MOutput,
  ] as const;
  const result =
    info.provider === "anthropic"
      ? await callAnthropic(
          ...args,
          info.costPer1MCacheWrite ?? info.costPer1MInput * 1.25,
          info.costPer1MCacheRead ?? info.costPer1MInput * 0.1,
          reasoning?.fields ?? {},
        )
      : await callOpenAI(...args, json);
  if (!result.content?.trim()) throw Error(info.modelId + " boş yanıt verdi.");
  return {
    ...result,
    rawResponse: {
      response: result.rawResponse,
      sourceDelivery: { ...identifyModel(result.rawResponse, info.modelId), requestedEffort: reasoning?.effort, accepted: packet.coverage },
    },
  };
}

async function callOpenAI(
  model: string,
  system: string,
  user: Array<Record<string, unknown>>,
  maxTokens: number,
  costIn: number,
  costOut: number,
  jsonMode = false,
): Promise<CallAgentResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw Error(model + " için sağlayıcı anahtarı bağlı değil; belge gönderilmedi.");

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      ...(/^(gpt-[5-9]|o[1-9])/.test(model) ? {} : { temperature: 0.3 }),
      ...(/^(gpt-[5-9]|o[1-9])/.test(model)
        ? { max_completion_tokens: maxTokens }
        : { max_tokens: maxTokens }),
      ...(jsonMode && { response_format: { type: "json_object" } }),
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(
      `OpenAI ${res.status}: istek reddedildi. Gönderim boyutunu ve model desteğini kontrol edin.`,
    );
  }
  const data = await res.json();
  if (data.choices?.[0]?.finish_reason !== "stop" || !data.choices?.[0]?.message?.content)
    throw Error(model + " yanıtı tamamlanmadı: " + String(data.choices?.[0]?.finish_reason));
  const content = data.choices[0].message.content;
  const inputTokens = data.usage?.prompt_tokens ?? 0;
  const outputTokens = data.usage?.completion_tokens ?? 0;
  const cost = (inputTokens * costIn + outputTokens * costOut) / 1_000_000;
  return {
    content,
    tokensUsed: { input: inputTokens, output: outputTokens },
    cost,
    rawResponse: data,
  };
}

async function callAnthropic(
  model: string,
  system: string,
  user: Array<Record<string, unknown>>,
  maxTokens: number,
  costIn: number,
  costOut: number,
  cacheWriteRate: number,
  cacheReadRate: number,
  reasoningFields: Record<string, unknown>,
): Promise<CallAgentResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw Error(model + " için sağlayıcı anahtarı bağlı değil; belge gönderilmedi.");

  const baseURL = process.env.ANTHROPIC_BASE_URL?.replace(/\/$/, "") || "https://api.anthropic.com";

  const res = await fetch(`${baseURL}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      Authorization: `Bearer ${apiKey}`, // OneProvider proxy de bunu bekleyebilir
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      ...reasoningFields,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(
      `Anthropic ${res.status}: istek reddedildi. Gönderim boyutunu ve model desteğini kontrol edin.`,
    );
  }
  const data = await res.json();
  if (!["end_turn", "stop_sequence"].includes(data.stop_reason))
    throw Error(model + " yanıtı tamamlanmadı: " + String(data.stop_reason));
  const content = Array.isArray(data.content)
    ? data.content
        .filter((c: { type: string }) => c.type === "text")
        .map((c: { text: string }) => c.text)
        .join("\n")
    : (data.content?.[0]?.text ?? "");
  const billedInput = data.usage?.input_tokens ?? 0;
  const write = data.usage?.cache_creation_input_tokens ?? 0,
    read = data.usage?.cache_read_input_tokens ?? 0;
  const inputTokens = billedInput + write + read;
  const outputTokens = data.usage?.output_tokens ?? 0;
  const cost =
    (billedInput * costIn +
      write * cacheWriteRate +
      read * cacheReadRate +
      outputTokens * costOut) /
    1_000_000;
  return {
    content,
    tokensUsed: { input: inputTokens, output: outputTokens },
    cost,
    rawResponse: data,
  };
}

async function callOpenAINativeWord(
  info: ModelInfo,
  system: string,
  question: string,
  packet: SourcePacket,
  maxTokens: number,
  json: boolean,
) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw Error(info.modelId + " için sağlayıcı anahtarı bağlı değil.");
  const accepted = [...packet.coverage];
  const parts: Record<string, unknown>[] = [];
  let fileBytes = 0;
  function attach(file: { fileName: string; mime: string; data: string }, image: boolean) {
    fileBytes += Buffer.byteLength(file.data, "base64");
    if (fileBytes >= 50_000_000)
      throw Error(
        "OpenAI dosya isteğinin 50 MB sınırı aşıldı. Önemli sayfaları seçin veya evrakları bölün.",
      );
    const uri = "data:" + file.mime + ";base64," + file.data;
    parts.push(
      image
        ? { type: "input_image", image_url: uri, detail: "auto" }
        : { type: "input_file", filename: file.fileName, file_data: uri },
    );
  }
  if (packet.otherText) parts.push({ type: "input_text", text: packet.otherText });
  for (const word of packet.nativeWord || []) {
    parts.push({ type: "input_text", text: "Asıl Word belgesi: " + word.fileName });
    attach(word, false);
    const count = packet.files.filter((f) => f.fileName === word.fileName && f.embeddedName).length;
    accepted[word.index] =
      word.fileName + " — asıl DOCX + " + count + " gömülü görsel; sabit sayfa eşlemesi yok";
  }
  for (const file of packet.files) {
    parts.push({ type: "input_text", text: file.label });
    attach(file, file.mime.startsWith("image/"));
  }
  parts.push({
    type: "input_text",
    text: "Kaynak kapsamı\n" + accepted.join("\n") + "\n\n" + question,
  });
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model: info.modelId,
      store: false,
      instructions: system + "\n" + evidenceInstructions,
      input: [{ role: "user", content: parts }],
      max_output_tokens: maxTokens,
      ...(json && { text: { format: { type: "json_object" } } }),
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(
      "OpenAI " +
        response.status +
        ": asıl Word dosyası kabul edilmedi. Boyutu ve seçilen modelin dosya desteğini kontrol edin.",
    );
  }
  const data = await response.json();
  if (data.status !== "completed")
    throw Error(
      info.modelId +
        " yanıtı tamamlanmadı: " +
        String(data.incomplete_details?.reason || data.status),
    );
  type Output = { type: string; content?: { type: string; text?: string }[] };
  const content = ((data.output as Output[]) || [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content || [])
    .filter((o) => o.type === "output_text")
    .map((o) => o.text || "")
    .join("\n")
    .trim();
  if (!content) throw Error(info.modelId + " boş yanıt verdi.");
  const input = data.usage?.input_tokens || 0,
    output = data.usage?.output_tokens || 0;
  return {
    content,
    tokensUsed: { input, output },
    cost: (input * info.costPer1MInput + output * info.costPer1MOutput) / 1e6,
    rawResponse: { response: data, sourceDelivery: { ...identifyModel(data, info.modelId), accepted } },
  };
}
