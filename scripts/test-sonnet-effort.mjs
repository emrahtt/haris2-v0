// Explicit, preview-only synthetic evaluation. Never print credentials or raw responses.
if (
  process.env.VERCEL_ENV !== "preview" ||
  process.env.VERCEL_GIT_COMMIT_REF !== "haris/sonnet55-effort-preview"
) {
  console.log("SONNET_EVAL skipped: not the isolated preview.");
  process.exit(0);
}
const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.log("SONNET_EVAL blocked: API key unavailable.");
  process.exit(1);
}

const model = "claude-sonnet-5-5";
const maxTokens = 6000;
const prompt = `All facts and rules below are fictitious. Return only a JSON object with
exactly four keys: allocation, bug, case, order.
1. Coding algorithm: Given intervals [1,3], [2,5], [4,6], [6,9], [8,10],
select the maximum number of non-overlapping intervals using earliest-finish
greedy scheduling. An interval may start exactly when another ends. Return
the chosen intervals as an array of arrays in allocation.
2. Debugging: Function sum uses "for (let i=0; i<=values.length; i++) total+=values[i]".
Return the corrected loop condition as a string in bug (no spaces).
3. Fictitious contract law: Rule T1 allows damages of 10 units per late day,
capped at 25 units. Rule T2 excludes excused days. A delivery is 5 days late;
2 of those days are excused. Return {"days":3,"damages":number,"rules":["T1","T2"]}
with the correct computed values in case. No actual legal citations.
4. Ordering: In a fictional workflow, A before C, D after B, B after A,
C before D. Pick the lexicographically first valid order. Return a string
of four uppercase letters without spaces in order.`;

function evaluate(value) {
  return {
    algorithm: JSON.stringify(value?.allocation) === "[[1,3],[4,6],[6,9]]",
    bug: value?.bug === "i<values.length",
    legal: value?.case?.days === 3 && value?.case?.damages === 25 &&
      JSON.stringify(value?.case?.rules) === '["T1","T2"]',
    instruction: value?.order === "ABCD" &&
      JSON.stringify(Object.keys(value ?? {}).sort()) ===
      '["allocation","bug","case","order"]',
  };
}

let estimatedCredits = 0;
for (const effort of ["high", "xhigh", "max"]) {
  const start = Date.now();
  try {
    const response = await fetch("https://aiapiflow.com/v1/messages", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(100_000),
      headers: {
        "content-type": "application/json",
        "x-api-key": key,
        authorization: "Bearer " + key,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model, max_tokens: maxTokens, thinking: { type: "adaptive" },
        output_config: { effort }, messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!response.ok) {
      const errorBody = (await response.text()).slice(0, 8000);
      let parsed;
      try { parsed = JSON.parse(errorBody); } catch {}
      const description = String(parsed?.error?.message ?? parsed?.message ?? "");
      const diagnostic = /model.{0,100}(not found|not available|not supported|does not exist|unavailable|access)|no available (channel|model)/i.test(description)
        ? "model_unavailable"
        : /group|channel|route|pool/i.test(description)
          ? "group_or_routing"
          : /api.?key|token|auth|credential/i.test(description)
            ? "authentication"
            : /effort|thinking|output_config/i.test(description)
              ? "reasoning_parameter"
              : /balance|quota|credit/i.test(description)
                ? "balance_or_quota"
                : parsed ? "json_error" : "non_json_error";
      console.log("SONNET_EVAL " + JSON.stringify({ effort, http: response.status, diagnostic, ms: Date.now() - start }));
      if ([401, 403, 404, 429].includes(response.status)) break;
      continue;
    }
    const data = await response.json();
    const answer = (Array.isArray(data.content) ? data.content : [])
      .filter(block => block.type === "text").map(block => block.text).join("\n").trim();
    let value;
    try { value = JSON.parse(answer); } catch {}
    const checks = evaluate(value);
    const usage = data.usage || {};
    const input = Number(usage.input_tokens || 0);
    const output = Number(usage.output_tokens || 0);
    // Conservative estimate using the published 2.5x group rate.
    const creditEstimate = 2.5 * (input * 2 + output * 10 +
      Number(usage.cache_creation_input_tokens || 0) * 4 +
      Number(usage.cache_read_input_tokens || 0) * 0.1) / 1e6;
    estimatedCredits += creditEstimate;
    console.log("SONNET_EVAL " + JSON.stringify({
      effort, http: response.status, reportedModel: data.model ?? null,
      stop: data.stop_reason ?? null, ms: Date.now() - start,
      input, output, estimatedCredits: creditEstimate, checks,
      score: 25 * Object.values(checks).filter(Boolean).length,
    }));
    if (estimatedCredits > 0.65 || output > maxTokens) break;
  } catch (error) {
    console.log("SONNET_EVAL " + JSON.stringify({
      effort, error: error?.name ?? "Error", ms: Date.now() - start,
    }));
    break;
  }
}
console.log("SONNET_EVAL_TOTAL " + JSON.stringify({ estimatedCredits }));
