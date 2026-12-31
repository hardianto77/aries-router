export const ORCAROUTER_API_BASE_URL = "https://api.orcarouter.ai/v1";
export const ORCAROUTER_CHAT_COMPLETIONS_URL = `${ORCAROUTER_API_BASE_URL}/chat/completions`;
export const ORCAROUTER_MODELS_URL = `${ORCAROUTER_API_BASE_URL}/models`;
export const ORCAROUTER_PORTAL_BASE_URL = "https://www.orcarouter.ai";
export const ORCAROUTER_DEVICE_CODE_URL = `${ORCAROUTER_PORTAL_BASE_URL}/api/v1/auth/device/code`;
export const ORCAROUTER_DEVICE_TOKEN_URL = `${ORCAROUTER_PORTAL_BASE_URL}/api/v1/auth/device/token`;
export const ORCAROUTER_KEY_INFO_URL = `${ORCAROUTER_PORTAL_BASE_URL}/api/v1/auth/key`;
export const ORCAROUTER_CREDITS_URL = `${ORCAROUTER_PORTAL_BASE_URL}/api/v1/credits`;
export const ORCAROUTER_OAUTH_CLIENT_ID = "aries-router";
export const ORCAROUTER_OAUTH_SCOPE = "api";

const asPositiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export function isFreeOrcarouterModel(model) {
  const id = String(typeof model === "string" ? model : model?.id || "").trim().toLowerCase();
  if (!id) return false;
  if (id === "orcarouter/free" || id.endsWith("-free") || id.endsWith(":free") || id.endsWith("/free")) {
    return true;
  }
  if (typeof model === "object" && model !== null) {
    if (model.isFree === true || model.free === true) return true;
    const p = model.pricing;
    if (p) {
      if (p.request !== undefined && Number(p.request) === 0 && p.prompt === undefined && p.completion === undefined) {
        return true;
      }
      if (p.prompt !== undefined && p.completion !== undefined && Number(p.prompt) === 0 && Number(p.completion) === 0) {
        return true;
      }
    }
  }
  return false;
}

export function normalizeOrcarouterModels(payload) {
  const raw = Array.isArray(payload)
    ? payload
    : payload?.data || payload?.models || payload?.results || [];
  if (!Array.isArray(raw)) return [];

  return raw
    .map((m) => {
      const id = typeof m?.id === "string" ? m.id.trim() : "";
      if (!id) return null;
      const outMods = m?.architecture?.output_modalities;
      if (Array.isArray(outMods) && outMods.length > 0 && !outMods.includes("text")) {
        return null;
      }
      const inMods = m?.architecture?.input_modalities;
      const contextLength = asPositiveInt(m.context_length ?? m.context_window ?? m.top_provider?.context_length);
      const maxOutputTokens = asPositiveInt(m.max_output_tokens ?? m.maxOutput ?? m.top_provider?.max_completion_tokens);
      const vision = Array.isArray(inMods) ? inMods.includes("image") : undefined;

      return {
        id,
        name: m.name || id,
        isFree: isFreeOrcarouterModel(m),
        ...(contextLength ? { contextLength } : {}),
        ...(maxOutputTokens ? { maxOutputTokens, maxOutput: maxOutputTokens } : {}),
        ...(vision !== undefined ? { vision, isVL: vision } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isFree) - Number(a.isFree) || String(a.id).localeCompare(String(b.id)));
}

export function createOrcarouterProbe(token) {
  return {
    url: ORCAROUTER_KEY_INFO_URL,
    options: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${String(token || "").trim()}`,
        Accept: "application/json",
      },
    },
  };
}

export function isOrcarouterCredentialAccepted(status) {
  return status >= 200 && status < 300;
}

export function getOrcarouterValidationError(status) {
  if (status === 401 || status === 403) {
    return "Invalid or inactive OrcaRouter API key";
  }
  return `Unable to verify OrcaRouter credential (HTTP ${status})`;
}
