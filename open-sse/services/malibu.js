export const MALIBU_BASE_URL = "https://api.malibu.tech/v1";
export const MALIBU_CHAT_COMPLETIONS_URL = `${MALIBU_BASE_URL}/chat/completions`;
export const MALIBU_MODELS_URL = `${MALIBU_BASE_URL}/models`;
export const MALIBU_USAGE_URL = `${MALIBU_BASE_URL}/usage`;
export const MALIBU_PORTAL_BASE_URL = "https://malibu.tech";
export const MALIBU_CONNECT_URL = `${MALIBU_PORTAL_BASE_URL}/console/connect`;
export const MALIBU_DEVICE_START_URL = `${MALIBU_BASE_URL}/auth/device/start`;
export const MALIBU_DEVICE_POLL_URL = `${MALIBU_BASE_URL}/auth/device/poll`;

const MALIBU_FREE_NO_CARD_IDS = new Set([
  "glm-5.3-flash-uncensored",
  "zai-org/glm-5.3-flash-uncensored",
  "gpt-6-luna-free",
]);

const asPositiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export function isFreeMalibuModel(model) {
  const id = String(typeof model === "string" ? model : model?.id || "").trim().toLowerCase();
  if (!id) return false;
  // Malibu gates deepseek-v4.1-flash-1214-free behind active paid subscription (403 free_model_requires_subscription).
  if (MALIBU_FREE_NO_CARD_IDS.has(id)) return true;
  if (typeof model === "object" && model !== null) {
    if (model.isFree === true || model.free === true) return true;
    const p = model.pricing;
    if (p && Number(p.prompt) === 0 && Number(p.completion) === 0) return true;
  }
  return false;
}

export function normalizeMalibuModels(payload) {
  const raw = Array.isArray(payload)
    ? payload
    : payload?.data || payload?.models || payload?.results || [];
  if (!Array.isArray(raw)) return [];

  return raw
    .map((m) => {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id) return null;
      const caps = m.capabilities || {};
      const contextLength = asPositiveInt(m.context_length ?? m.context_window ?? caps.max_context_tokens ?? caps.context_length);
      const maxOutputTokens = asPositiveInt(m.max_output_tokens ?? m.maxOutput ?? caps.max_output_tokens);
      const vision = typeof caps.vision === "boolean" ? caps.vision : undefined;
      const reasoning = typeof caps.reasoning === "boolean" ? caps.reasoning : undefined;

      return {
        id,
        name: m.name || id,
        isFree: isFreeMalibuModel(m),
        ...(contextLength ? { contextLength } : {}),
        ...(maxOutputTokens ? { maxOutputTokens, maxOutput: maxOutputTokens } : {}),
        ...(vision !== undefined ? { vision, isVL: vision } : {}),
        ...(reasoning !== undefined ? { reasoning, isReasoning: reasoning } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isFree) - Number(a.isFree) || String(a.id).localeCompare(String(b.id)));
}

export function createMalibuApiKeyProbe(apiKey) {
  return {
    url: MALIBU_USAGE_URL,
    options: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${String(apiKey || "").trim()}`,
        Accept: "application/json",
      },
    },
  };
}

export function isMalibuApiKeyAccepted(status) {
  return status >= 200 && status < 300;
}

export function getMalibuApiKeyValidationError(status) {
  if (status === 401 || status === 403) {
    return "Invalid or inactive Malibu API key";
  }
  return `Unable to verify Malibu API key (HTTP ${status})`;
}
