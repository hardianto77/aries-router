export const OPENFERENCE_BASE_URL = "https://api.openference.com/v1";
export const OPENFERENCE_CHAT_COMPLETIONS_URL = `${OPENFERENCE_BASE_URL}/chat/completions`;
export const OPENFERENCE_MODELS_URL = `${OPENFERENCE_BASE_URL}/models`;
export const OPENFERENCE_PORTAL_BASE_URL = "https://openference.com";
export const OPENFERENCE_DEVICE_CODE_URL = `${OPENFERENCE_PORTAL_BASE_URL}/oauth/device`;
export const OPENFERENCE_TOKEN_URL = `${OPENFERENCE_PORTAL_BASE_URL}/oauth/token`;
export const OPENFERENCE_USERINFO_URL = `${OPENFERENCE_PORTAL_BASE_URL}/api/user/me`;
export const OPENFERENCE_OAUTH_CLIENT_ID = "openference-pi";
export const OPENFERENCE_OAUTH_SCOPE = "openid model:invoke offline_access";
export const OPENFERENCE_USER_AGENT = "pi/openference";

const asPositiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

export function isFreeOpenferenceModel(model) {
  const id = String(typeof model === "string" ? model : model?.id || "").trim().toLowerCase();
  if (!id) return false;
  if (id.endsWith("-free") || id.endsWith(":free") || id.endsWith("/free")) return true;
  if (typeof model === "object" && model !== null) {
    if (model.isFree === true || model.free === true) return true;
    const p = model.pricing;
    if (p && p.prompt !== undefined && p.completion !== undefined && Number(p.prompt) === 0 && Number(p.completion) === 0) {
      return true;
    }
  }
  return false;
}

export function normalizeOpenferenceModels(payload) {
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
      const caps = m.capabilities || {};
      const inMods = m?.architecture?.input_modalities;
      const contextLength = asPositiveInt(m.context_length ?? m.context_window ?? m.top_provider?.context_length);
      const maxOutputTokens = asPositiveInt(m.max_output_tokens ?? m.maxOutput ?? m.top_provider?.max_completion_tokens);
      const vision = typeof caps.vision === "boolean"
        ? caps.vision
        : (Array.isArray(inMods) ? inMods.includes("image") : undefined);

      return {
        id,
        name: m.name || id,
        isFree: isFreeOpenferenceModel(m),
        ...(contextLength ? { contextLength } : {}),
        ...(maxOutputTokens ? { maxOutputTokens, maxOutput: maxOutputTokens } : {}),
        ...(vision !== undefined ? { vision, isVL: vision } : {}),
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.isFree) - Number(a.isFree) || String(a.id).localeCompare(String(b.id)));
}

export function createOpenferenceProbe(token) {
  return {
    url: OPENFERENCE_USERINFO_URL,
    options: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${String(token || "").trim()}`,
        Accept: "application/json",
        "User-Agent": OPENFERENCE_USER_AGENT,
      },
    },
  };
}

export function isOpenferenceCredentialAccepted(status) {
  return status >= 200 && status < 300;
}

export function getOpenferenceValidationError(status) {
  if (status === 401 || status === 403) {
    return "Invalid or expired Openference credential";
  }
  return `Unable to verify Openference credential (HTTP ${status})`;
}
