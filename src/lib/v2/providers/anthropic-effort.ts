import type { ModelRole } from "./index";

const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type AnthropicEffort = (typeof EFFORT_LEVELS)[number];

export function anthropicEffortConfig(
  modelId: string,
  role: ModelRole | undefined,
  maxTokens: number,
  testRun = false,
  override?: AnthropicEffort,
) {
  const variable = role ? `HARIS_${role.toUpperCase()}_EFFORT` : undefined;
  const configured = override ?? (variable ? process.env[variable]?.trim() : undefined);

  if (!configured) return { effort: undefined, maxTokens, fields: {} };
  if (!EFFORT_LEVELS.some((level) => level === configured)) {
    throw new Error(`${variable ?? "Anthropic effort"}: geçersiz seviye '${configured}'.`);
  }
  if (modelId !== "claude-sonnet-5-5" && modelId !== "claude-opus-5-5") {
    throw new Error(`${variable ?? "Anthropic effort"}: ${modelId} için adaptif muhakeme yapılandırması desteklenmiyor.`);
  }

  const effort = configured as AnthropicEffort;
  // MAX/XHIGH düşünme ve yanıt için aynı token bütçesini kullanır.
  // Sentetik testlerin önceden belirlenen token sınırını koru.
  const budget = !testRun && (effort === "max" || effort === "xhigh")
    ? Math.max(maxTokens, 16_000)
    : maxTokens;

  return {
    effort,
    maxTokens: budget,
    fields: {
      thinking: { type: "adaptive" as const },
      output_config: { effort },
    },
  };
}
