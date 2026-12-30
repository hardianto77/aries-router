import { proxyAwareFetch } from "../utils/proxyFetch.js";

/**
 * FreeMilk (Milq) / opencode-freemilk-auth shared bridge & direct-profile helpers.
 *
 * Supports two connection modes uniformly:
 * 1. Bridge Mode (opencode-freemilk-auth contract):
 *    Talks to a freemilk-bridge instance (default http://127.0.0.1:18611/v1)
 *    with a bearer key (fmb_<accountId>_... or BRIDGE_API_KEY), enumerates
 *    /v1/models, and reports pool health from /health.
 * 2. Direct Profile Mode (freemilk-bridge credentials.json / captured profile):
 *    Speaks directly to a FreeMilk upstream provider profile (baseURL, apiKey,
 *    protocol: "openai" | "anthropic" | "responses", models, extraHeaders,
 *    sessionId, maxApiTokens, refreshCredentials) without needing Python bridge.
 */

export const FREEMILK_DEFAULT_BASE = "http://127.0.0.1:18611/v1";
export const FREEMILK_DEFAULT_MODEL = "opus-5.5";
export const FREEMILK_USER_AGENT = "opencode-freemilk-auth/0.1.0";
export const FREEMILK_ANTHROPIC_VERSION = "2023-06-01";
const PROBE_TIMEOUT_MS = 10_000;

export function trimFreeMilkBase(url) {
  const raw = String(url || FREEMILK_DEFAULT_BASE).trim().replace(/\/+$/, "");
  return raw || FREEMILK_DEFAULT_BASE;
}

export function freeMilkRootOf(baseUrl) {
  return trimFreeMilkBase(baseUrl).replace(/\/v1$/i, "");
}

export function normalizeFreeMilkProtocol(protocol) {
  const p = String(protocol || "openai").trim().toLowerCase();
  if (p === "anthropic" || p === "claude") return "anthropic";
  if (p === "responses" || p === "openai-responses") return "responses";
  return "openai";
}

export function joinFreeMilkUpstreamUrl(baseUrl, protocol = "openai") {
  const base = String(baseUrl || FREEMILK_DEFAULT_BASE).trim().replace(/\/+$/, "");
  const proto = normalizeFreeMilkProtocol(protocol);
  if (proto === "anthropic") {
    if (base.endsWith("/messages")) return base;
    return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`;
  }
  if (proto === "responses") {
    return base.endsWith("/responses") ? base : `${base}/responses`;
  }
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

export function isFreeMilkDirectProfile(credentialsOrPsd) {
  const psd = credentialsOrPsd?.providerSpecificData || credentialsOrPsd || {};
  if (psd.mode === "profile") return true;
  if (psd.mode === "bridge") return false;
  return Boolean(psd.profileBaseUrl || psd.refreshCredentials || (psd.protocol && psd.protocol !== "bridge"));
}

export function extractFreeMilkProfile(credentials = {}) {
  const psd = credentials?.providerSpecificData || {};
  const direct = isFreeMilkDirectProfile(psd);
  const protocol = direct ? normalizeFreeMilkProtocol(psd.protocol) : "openai";
  const baseURL = direct
    ? String(psd.profileBaseUrl || psd.baseUrl || FREEMILK_DEFAULT_BASE).trim()
    : trimFreeMilkBase(psd.baseUrl);
  const apiKey = String(credentials?.apiKey || credentials?.accessToken || psd.apiKey || "").trim();
  const models = (psd.models && typeof psd.models === "object" && !Array.isArray(psd.models)) ? psd.models : {};
  const extraHeaders = (psd.extraHeaders && typeof psd.extraHeaders === "object" && !Array.isArray(psd.extraHeaders)) ? psd.extraHeaders : {};
  return {
    direct,
    protocol,
    baseURL,
    apiKey,
    model: typeof psd.model === "string" ? psd.model.trim() : "",
    models,
    extraHeaders,
    sessionId: psd.sessionId || psd.sessionAffinity || "",
    maxApiTokens: Number.isFinite(Number(psd.maxApiTokens)) ? Number(psd.maxApiTokens) : 4096,
    refreshCredentials: (psd.refreshCredentials && typeof psd.refreshCredentials === "object") ? psd.refreshCredentials : null,
  };
}

export function resolveFreeMilkModel(profile, requestedModel) {
  const req = String(requestedModel || "").trim();
  const models = profile?.models || {};
  const candidates = [];
  if (req) {
    candidates.push(req);
    if (req.includes("/")) {
      const parts = req.split("/");
      for (let i = 1; i < parts.length; i++) {
        candidates.push(parts.slice(i).join("/"));
      }
    }
  }
  for (const cand of candidates) {
    if (Object.hasOwn(models, cand) && models[cand]) return String(models[cand]);
    if (cand === FREEMILK_DEFAULT_MODEL && profile?.model) return profile.model;
  }
  const upstreamIds = new Set(Object.values(models).filter(Boolean).map(String));
  if (profile?.model) upstreamIds.add(profile.model);
  for (const cand of candidates) {
    if (upstreamIds.has(cand)) return cand;
  }
  return candidates[candidates.length - 1] || profile?.model || FREEMILK_DEFAULT_MODEL;
}

export function knownFreeMilkAliases(profile) {
  const out = [];
  const models = profile?.models;
  if (models && typeof models === "object") {
    for (const k of Object.keys(models)) {
      if (k && !out.includes(k)) out.push(k);
    }
  }
  if (!out.includes(FREEMILK_DEFAULT_MODEL)) out.unshift(FREEMILK_DEFAULT_MODEL);
  return out;
}

export function buildFreeMilkUpstreamHeaders(profile) {
  const headers = {};
  for (const [k, v] of Object.entries(profile?.extraHeaders || {})) {
    if (v !== undefined && v !== null && String(v) !== "") {
      headers[String(k)] = String(v);
    }
  }
  if (profile?.protocol === "anthropic") {
    headers["x-api-key"] = profile.apiKey;
    if (!Object.keys(headers).some((k) => k.toLowerCase() === "anthropic-version")) {
      headers["anthropic-version"] = FREEMILK_ANTHROPIC_VERSION;
    }
  } else {
    headers["Authorization"] = `Bearer ${profile.apiKey}`;
  }
  if (profile?.direct && profile?.sessionId) {
    headers["X-Session-Affinity"] = String(profile.sessionId);
  }
  if (!profile?.direct && !Object.keys(headers).some((k) => k.toLowerCase() === "user-agent")) {
    headers["User-Agent"] = FREEMILK_USER_AGENT;
  }
  headers["Content-Type"] = "application/json";
  return headers;
}

async function fetchBridgeJson(url, key = null, headersExtra = null, proxyOptions = null, signal = null) {
  const headers = {
    Accept: "application/json",
    "User-Agent": FREEMILK_USER_AGENT,
    ...(headersExtra || {}),
  };
  if (key && !headers["x-api-key"] && !headers.Authorization) {
    headers.Authorization = `Bearer ${key}`;
  }
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const res = await proxyAwareFetch(url, { method: "GET", headers, signal: sig }, proxyOptions);
  const body = await res.json().catch(() => null);
  return { res, body };
}

export async function fetchFreeMilkHealth(baseUrl = FREEMILK_DEFAULT_BASE, proxyOptions = null, signal = null) {
  const healthUrl = `${freeMilkRootOf(baseUrl)}/health`;
  try {
    const { res, body } = await fetchBridgeJson(healthUrl, null, null, proxyOptions, signal);
    if (!res.ok) {
      return { ok: false, status: res.status, error: `bridge /health answered ${res.status}` };
    }
    const accounts = Number(body?.accounts ?? 0);
    const accountsHealthy = Number(body?.accountsHealthy ?? 0);
    return {
      ok: true,
      service: body?.service || "freemilk-bridge",
      version: body?.version || null,
      configured: Boolean(body?.configured),
      accounts,
      accountsHealthy,
      summary: `${accountsHealthy}/${accounts} accounts healthy`,
      raw: body,
    };
  } catch (err) {
    return { ok: false, error: err?.message || "Cannot reach freemilk-bridge" };
  }
}

export async function fetchFreeMilkBridgeModels({ baseUrl = FREEMILK_DEFAULT_BASE, apiKey = "", proxyOptions = null, signal = null } = {}) {
  const base = trimFreeMilkBase(baseUrl);
  const { res, body } = await fetchBridgeJson(`${base}/models`, apiKey, null, proxyOptions, signal);
  const list = Array.isArray(body?.data)
    ? body.data
    : Array.isArray(body?.models)
      ? body.models
      : [];
  const models = list
    .map((m) => (typeof m === "string" ? m : m?.id))
    .map((id) => String(id || "").trim())
    .filter(Boolean);
  return { res, body, baseUrl: base, models };
}

export async function verifyFreeMilkConnection({ baseUrl, apiKey, providerSpecificData = null, proxyOptions = null, signal = null } = {}) {
  const key = String(apiKey || "").trim();
  const profile = extractFreeMilkProfile({
    apiKey: key,
    providerSpecificData: { ...(providerSpecificData || {}), ...(baseUrl ? { baseUrl } : {}) },
  });

  if (!profile.apiKey) {
    return { valid: false, error: "Bridge key or FreeMilk profile apiKey is required." };
  }

  if (profile.direct) {
    if (!profile.baseURL || !/^https?:\/\//i.test(profile.baseURL)) {
      return { valid: false, error: "Direct FreeMilk profile requires a valid http(s) baseURL." };
    }
    const root = String(profile.baseURL).replace(/\/+$/, "");
    const modelsUrl = root.endsWith("/v1") ? `${root}/models` : `${root}/v1/models`;
    try {
      const headers = buildFreeMilkUpstreamHeaders(profile);
      delete headers["Content-Type"];
      const { res, body } = await fetchBridgeJson(modelsUrl, null, headers, proxyOptions, signal);
      if (res.status === 401 || res.status === 403) {
        return { valid: false, status: res.status, error: body?.error?.message || `Upstream rejected profile key (${res.status})` };
      }
      const discovered = Array.isArray(body?.data)
        ? body.data.map((m) => String(m?.id || "").trim()).filter(Boolean)
        : knownFreeMilkAliases(profile);
      return {
        valid: true,
        mode: "profile",
        protocol: profile.protocol,
        baseUrl: profile.baseURL,
        models: discovered.length ? discovered : knownFreeMilkAliases(profile),
        warning: res.ok ? null : `Verified config (${profile.protocol}); /models returned HTTP ${res.status}`,
      };
    } catch {
      return {
        valid: true,
        mode: "profile",
        protocol: profile.protocol,
        baseUrl: profile.baseURL,
        models: knownFreeMilkAliases(profile),
        warning: "Profile saved; /models probe not supported by direct upstream.",
      };
    }
  }

  // Bridge mode (opencode-freemilk-auth contract)
  let out;
  try {
    out = await fetchFreeMilkBridgeModels({
      baseUrl: profile.baseURL,
      apiKey: profile.apiKey,
      proxyOptions,
      signal,
    });
  } catch (err) {
    return {
      valid: false,
      error: `Cannot reach ${profile.baseURL} — is freemilk-bridge running? (${err?.message || err})`,
    };
  }

  if (out.res.status === 401) {
    return { valid: false, status: 401, error: "freemilk-bridge rejected this key" };
  }
  if (!out.res.ok) {
    return { valid: false, status: out.res.status, error: `freemilk-bridge answered ${out.res.status}` };
  }

  const health = await fetchFreeMilkHealth(profile.baseURL, proxyOptions, signal).catch(() => null);
  return {
    valid: true,
    mode: "bridge",
    baseUrl: out.baseUrl,
    models: out.models.length ? out.models : [FREEMILK_DEFAULT_MODEL],
    health,
    warning: health?.ok ? `freemilk-bridge · ${health.summary}` : null,
  };
}

function findKeyMaterial(obj, depth = 0) {
  const found = {};
  if (depth > 3 || !obj || typeof obj !== "object" || Array.isArray(obj)) return found;
  for (const [key, value] of Object.entries(obj)) {
    const lk = String(key).toLowerCase();
    if (["apikey", "api_key", "accesstoken", "access_token", "token"].includes(lk) && typeof value === "string" && value.trim()) {
      found.apiKey ??= value.trim();
    } else if (["baseurl", "base_url"].includes(lk) && typeof value === "string" && value.trim()) {
      found.baseURL ??= value.trim();
    } else if (lk === "refreshcredentials" && value && typeof value === "object") {
      found.refreshCredentials ??= value;
    }
  }
  for (const nestedKey of ["data", "profile", "credentials", "result"]) {
    if (obj[nestedKey] && typeof obj[nestedKey] === "object") {
      for (const [k, v] of Object.entries(findKeyMaterial(obj[nestedKey], depth + 1))) {
        found[k] ??= v;
      }
    }
  }
  return found;
}

export async function refreshFreeMilkDirectProfile({ credentials, proxyOptions = null, signal = null } = {}) {
  const profile = extractFreeMilkProfile(credentials);
  const refresh = profile.refreshCredentials;
  if (!profile.direct || !refresh) return null;

  const url = refresh.url || refresh.endpoint || refresh.refreshUrl;
  if (!url || !/^https?:\/\//i.test(String(url))) return null;

  const method = String(refresh.method || "POST").toUpperCase();
  const headers = { "Content-Type": "application/json" };
  if (refresh.headers && typeof refresh.headers === "object") {
    for (const [k, v] of Object.entries(refresh.headers)) {
      headers[String(k)] = String(v);
    }
  }

  let bodyObj = refresh.body;
  if (bodyObj === undefined || bodyObj === null) {
    bodyObj = {};
    for (const [k, v] of Object.entries(refresh)) {
      if (!["url", "endpoint", "refreshUrl", "method", "headers"].includes(k) && (typeof v !== "object" || v === null)) {
        bodyObj[k] = v;
      }
    }
  }

  try {
    const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS);
    const res = await proxyAwareFetch(String(url), {
      method,
      headers,
      ...(method !== "GET" ? { body: JSON.stringify(bodyObj) } : {}),
      signal: sig,
    }, proxyOptions);
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    const json = await res.json().catch(() => null);
    const found = findKeyMaterial(json);
    if (!found.apiKey) return null;

    const nextPsd = {
      ...(credentials?.providerSpecificData || {}),
      mode: "profile",
      ...(found.baseURL ? { profileBaseUrl: found.baseURL, baseUrl: found.baseURL } : {}),
      ...(found.refreshCredentials ? { refreshCredentials: found.refreshCredentials } : {}),
    };
    return {
      apiKey: found.apiKey,
      accessToken: found.apiKey,
      providerSpecificData: nextPsd,
    };
  } catch {
    return null;
  }
}

function normalizeSingleProfileEntry(entry, idx, defaultBaseUrl = FREEMILK_DEFAULT_BASE, namePrefix = "FreeMilk") {
  if (!entry || typeof entry !== "object") return null;

  const profileBaseUrl = String(entry.baseURL || entry.baseUrl || "").trim();
  const apiKey = String(entry.apiKey || entry.api_key || entry.bridgeKey || "").trim();
  const bridgeKey = String(entry.bridgeKey || "").trim();
  const accountLabel = entry.id || entry.name || entry.email || `${idx + 1}`;
  const displayName = `${namePrefix}-${accountLabel}`;

  if (profileBaseUrl && apiKey) {
    const protocol = normalizeFreeMilkProtocol(entry.protocol);
    const models = (entry.models && typeof entry.models === "object" && !Array.isArray(entry.models))
      ? entry.models
      : (entry.model ? { [FREEMILK_DEFAULT_MODEL]: String(entry.model) } : { [FREEMILK_DEFAULT_MODEL]: FREEMILK_DEFAULT_MODEL });
    return {
      name: displayName,
      authType: "apikey",
      apiKey,
      email: entry.email || null,
      providerSpecificData: {
        mode: "profile",
        protocol,
        profileBaseUrl,
        baseUrl: profileBaseUrl,
        ...(entry.model ? { model: String(entry.model) } : {}),
        models,
        ...(entry.extraHeaders && typeof entry.extraHeaders === "object" ? { extraHeaders: entry.extraHeaders } : {}),
        ...(entry.sessionId ? { sessionId: String(entry.sessionId) } : {}),
        ...(entry.sessionAffinity ? { sessionId: String(entry.sessionAffinity) } : {}),
        ...(entry.maxApiTokens ? { maxApiTokens: Number(entry.maxApiTokens) } : {}),
        ...(entry.refreshCredentials && typeof entry.refreshCredentials === "object" ? { refreshCredentials: entry.refreshCredentials } : {}),
        ...(entry.milq && typeof entry.milq === "object" ? { milq: entry.milq } : {}),
      },
    };
  }

  if (bridgeKey) {
    return {
      name: displayName,
      authType: "apikey",
      apiKey: bridgeKey,
      email: entry.email || null,
      providerSpecificData: {
        mode: "bridge",
        baseUrl: trimFreeMilkBase(entry.bridgeBaseUrl || defaultBaseUrl),
      },
    };
  }

  return null;
}

export function parseFreeMilkProfilePayload(rawInput, { bridgeBaseUrl = FREEMILK_DEFAULT_BASE, namePrefix = "FreeMilk" } = {}) {
  let parsed = rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) throw new Error("Empty FreeMilk profile JSON.");
    parsed = JSON.parse(trimmed);
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("FreeMilk profile must be a JSON object or array.");
  }

  const out = [];
  if (Array.isArray(parsed)) {
    parsed.forEach((item, idx) => {
      const normalized = normalizeSingleProfileEntry(item, idx, bridgeBaseUrl, namePrefix);
      if (normalized) out.push(normalized);
    });
  } else {
    if (Array.isArray(parsed.accounts)) {
      parsed.accounts.forEach((item, idx) => {
        if (item?.dead) return;
        const normalized = normalizeSingleProfileEntry(item, idx, bridgeBaseUrl, namePrefix);
        if (normalized) out.push(normalized);
      });
    }
    const topLevel = normalizeSingleProfileEntry(parsed, out.length, bridgeBaseUrl, namePrefix);
    if (topLevel) {
      const dup = out.some((x) => x.apiKey === topLevel.apiKey && x.providerSpecificData?.profileBaseUrl === topLevel.providerSpecificData?.profileBaseUrl);
      if (!dup) out.push(topLevel);
    }
  }

  if (out.length === 0) {
    throw new Error("No valid FreeMilk profile ({ baseURL, apiKey }) or bridgeKey found in JSON.");
  }
  return out;
}
