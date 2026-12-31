export const AETHERCOMPUTEE_BASE_URL = "https://api.aethercomputee.com/v1";
export const AETHERCOMPUTEE_CHAT_URL = `${AETHERCOMPUTEE_BASE_URL}/chat/completions`;
export const AETHERCOMPUTEE_MODELS_URL = `${AETHERCOMPUTEE_BASE_URL}/models`;

export const MUNITO_BASE_URL = "https://api.munito.ai/inference/v1";
export const MUNITO_CHAT_URL = `${MUNITO_BASE_URL}/chat/completions`;
export const MUNITO_MODELS_URL = `${MUNITO_BASE_URL}/models`;

export const DLNEW_BASE_URL = "https://api.dl.new/v1";
export const DLNEW_CHAT_URL = `${DLNEW_BASE_URL}/chat/completions`;
export const DLNEW_MODELS_URL = `${DLNEW_BASE_URL}/models`;

export const SUPERTOKEN_BASE_URL = "https://std.ai.id/v1";
export const SUPERTOKEN_CHAT_URL = `${SUPERTOKEN_BASE_URL}/chat/completions`;
export const SUPERTOKEN_MODELS_URL = `${SUPERTOKEN_BASE_URL}/models`;

const asPositiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

const AETHER_UNMETERED_FREE_IDS = new Set([
  "glm-5.3-flash",
  "deepseek-v4.1-flash",
  "mimo-2.6-flash",
]);

export function normalizeAetherComputeeModels(payload) {
  const raw = Array.isArray(payload) ? payload : payload?.data || payload?.models || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((m) => {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id) return null;
      const tier = String(m.tier || "").toLowerCase();
      const isFree = AETHER_UNMETERED_FREE_IDS.has(id) || tier.includes("unmetered");
      const contextLength = asPositiveInt(m.context_window ?? m.context_length);
      const maxOutput = asPositiveInt(m.max_output_tokens);
      const vision = Array.isArray(m.modalities) ? m.modalities.includes("image") : undefined;
      return {
        id,
        name: m.name || id,
        isFree,
        ...(contextLength ? { contextLength } : {}),
        ...(maxOutput ? { maxOutput, maxOutputTokens: maxOutput } : {}),
        ...(vision !== undefined ? { vision, isVL: vision } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isFree) - Number(a.isFree) || String(a.id).localeCompare(String(b.id)));
}

const MUNITO_FREE_WORKING_IDS = new Set([
  "deepseek-ai/deepseek-v4.1-flash-1017",
  "deepseek-ai/deepseek-v4.1-flash-1214",
  "google/gemma-4-12b",
  "thinkingmachines/inkling-2-mini",
]);

export function normalizeMunitoModels(payload) {
  const raw = Array.isArray(payload) ? payload : payload?.data || payload?.models || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((m) => {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id || !MUNITO_FREE_WORKING_IDS.has(id)) return null;
      return {
        id,
        name: m.name || id,
        isFree: true,
        contextLength: 1000000,
      };
    })
    .filter(Boolean);
}

const SUPERTOKEN_FREE_WORKING_IDS = new Set([
  "st/deepseek-v4.1-flash-free",
  "st/deepseek-ai/DeepSeek-V4-Flash-0731-free",
  "st/MiniMaxAI/MiniMax-M2.7:FREE",
]);

export function normalizeBearerModelsProvider(payload) {
  const raw = Array.isArray(payload) ? payload : payload?.data || payload?.models || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((m) => {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id) return null;
      const lower = id.toLowerCase();
      const p = m.pricing;
      // Note: st/zai-org/GLM-5.3-Flash:FREE currently returns upstream 401 from SuperToken's backend, so do not mark it isFree.
      const isFree =
        id.startsWith("st/")
          ? SUPERTOKEN_FREE_WORKING_IDS.has(id)
          : Boolean(
              m.isFree === true ||
              m.free === true ||
              m.access === "free" ||
              lower.endsWith("-free") ||
              lower.endsWith(":free") ||
              (p && Number(p.prompt) === 0 && Number(p.completion) === 0)
            );
      const contextLength = asPositiveInt(m.context_length ?? m.context_window);
      const maxOutput = asPositiveInt(m.max_output_tokens);
      const vision = typeof m.vision === "boolean" ? m.vision : undefined;
      return {
        id,
        name: m.display_name || m.name || id,
        isFree: Boolean(isFree),
        ...(contextLength ? { contextLength } : {}),
        ...(maxOutput ? { maxOutput, maxOutputTokens: maxOutput } : {}),
        ...(vision !== undefined ? { vision, isVL: vision } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isFree) - Number(a.isFree) || String(a.id).localeCompare(String(b.id)));
}

export function createBearerModelsProbe(url, apiKey) {
  return {
    url,
    options: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${String(apiKey || "").trim()}`,
        Accept: "application/json",
      },
    },
  };
}

export function createAetherComputeeProbe(apiKey) {
  return {
    url: AETHERCOMPUTEE_CHAT_URL,
    options: {
      method: "POST",
      headers: {
        Authorization: `Bearer ${String(apiKey || "").trim()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: "glm-5.3-flash",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 1,
      }),
    },
  };
}
