import { NextResponse } from "next/server";
import { getProviderConnectionById, getProviderNodeById, updateProviderConnection } from "@/models";

export const dynamic = "force-dynamic";
import { AI_PROVIDERS, isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import {
  extractFreeMilkProfile,
  fetchFreeMilkBridgeModels,
  knownFreeMilkAliases,
} from "open-sse/services/freemilkAuth.js";
import { GEMINI_CONFIG, ANTIGRAVITY_CONFIG, ZED_HOSTED_CONFIG } from "@/lib/oauth/constants/oauth";
import {
  extractConnectionTier,
  resolveAntigravityTier,
  decodeJwtPlanTier,
  formatTierLabel,
} from "@/shared/utils/accountTier";
import { refreshGoogleToken, refreshCodexToken, updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { resolveOllamaLocalHost } from "open-sse/config/providers.js";
import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveQoderModels } from "open-sse/services/qoderModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveZedModels, fetchZedAuthenticatedUser } from "open-sse/shared/zedAuth.js";
import { resolveCopilotModels } from "open-sse/services/copilotModels.js";
import { getGitHubUsage } from "open-sse/services/usage/github.js";
import { resolveClineModels, resolveClinepassModels } from "open-sse/services/clinepassModels.js";
import { NOUS_MODELS_URL, normalizeNousModels } from "open-sse/services/nous.js";
import { resolveMiniMaxModels } from "open-sse/services/minimaxModels.js";
import codexProvider from "open-sse/providers/registry/codex.js";
import { fetchGeminiWebModels } from "open-sse/executors/gemini-web.js";
import { fetchChatGptWebModels } from "open-sse/executors/chatgpt-web.js";
import { routeLlmtrModel } from "@/lib/llmtrModels";
import { FILTERS } from "../../suggested-models/filters.js";

const GEMINI_CLI_MODELS_URL = "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";

// Model discovery talks to provider endpoints the operator does not control,
// so every outbound list read races a fixed timeout. Without one, a stalled
// provider holds the request open and the dashboard shows "Fetching model
// list" with no end in sight. 20s matches what the retry budget elsewhere
// treats as a dead upstream: long enough for a slow catalog, short enough
// that a hung socket cannot pass for progress.
const MODELS_TIMEOUT_MS = 20000;

function withModelTimeout(init = {}, timeoutMs = MODELS_TIMEOUT_MS) {
  return { ...init, signal: AbortSignal.timeout(timeoutMs) };
}

async function fetchModelsResilient(url, init = {}, proxy = null) {
  const hasProxy = Boolean(proxy && (proxy.connectionProxyEnabled || proxy.vercelRelayUrl));
  if (!hasProxy) {
    return await proxyAwareFetch(url, withModelTimeout(init, MODELS_TIMEOUT_MS), null);
  }
  try {
    const res = await proxyAwareFetch(url, withModelTimeout(init, 10000), proxy);
    if ([407, 502, 503, 504, 524].includes(res.status)) {
      console.log(`[models] Proxied fetch returned ${res.status} for ${url}; retrying direct`);
      return await proxyAwareFetch(url, withModelTimeout(init, 10000), null);
    }
    return res;
  } catch (err) {
    console.log(`[models] Proxied fetch failed for ${url} (${err?.message || err}); retrying direct`);
    return await proxyAwareFetch(url, withModelTimeout(init, 10000), null);
  }
}

// Model discovery must identify as the same Codex CLI version as inference.
const CODEX_MODELS_URL = `https://chatgpt.com/backend-api/codex/models?client_version=${codexProvider.transport.cliVersion}`;

const parseOpenAIStyleModels = (data) => {
  if (Array.isArray(data)) return data;
  return data?.data || data?.models || data?.results || [];
};

const parseGeminiCliModels = (data) => {
  if (Array.isArray(data?.models)) {
    return data.models
      .map((item) => {
        const id = item?.id || item?.model || item?.name;
        if (!id) return null;
        return { id, name: item?.displayName || item?.name || id };
      })
      .filter(Boolean);
  }

  if (data?.models && typeof data.models === "object") {
    return Object.entries(data.models)
      .filter(([, info]) => !info?.isInternal)
      .map(([id, info]) => ({
        id,
        name: info?.displayName || info?.name || id,
      }));
  }

  return [];
};

const appendCodexReviewModels = (models) => models.flatMap((model) => {
  const id = model?.id || model?.slug || model?.model || model?.name;
  if (!id) return [];
  const name = model?.display_name || model?.displayName || model?.name || id;
  const normalized = { ...model, id, name };
  const isChatModel = (model?.type || "llm") !== "image" && !id.toLowerCase().includes("embed");
  if (!isChatModel || id.endsWith("-review")) return [normalized];
  return [
    normalized,
    {
      ...normalized,
      id: `${id}-review`,
      name: `${name} Review`,
      upstreamModelId: id,
      quotaFamily: "review",
    },
  ];
});

const parseCodexModels = (data) => appendCodexReviewModels(parseOpenAIStyleModels(data));

const createOpenAIModelsConfig = (url) => ({
  url,
  method: "GET",
  headers: { "Content-Type": "application/json" },
  authHeader: "Authorization",
  authPrefix: "Bearer ",
  parseResponse: parseOpenAIStyleModels
});

const parseLlmtrModels = (data) => parseOpenAIStyleModels(data).map(routeLlmtrModel).filter(Boolean);

const normalizeRoutedNousModels = (data) => normalizeNousModels(data).map((model) => ({
  ...model,
  // Live upstream IDs include a vendor namespace (for example,
  // stepfun/step-5-preview:free). Prefix the owning aries provider so Basic
  // Chat does not parse that namespace as the provider itself.
  id: `nous/${model.id}`,
  upstreamModelId: model.id,
}));

const getStaticProviderModels = (providerId) =>
  getModelsByProviderId(providerId).map((model) => ({
    ...model,
    id: model.id,
    name: model.name || model.id,
  }));

function resolveConnectionAuthType(connection) {
  if (connection?.authType) return connection.authType;
  if (connection?.apiKey && !connection?.accessToken) return "apikey";
  return "oauth";
}

function getRegistryModelsConfig(providerId) {
  const entry = AI_PROVIDERS?.[providerId];
  const fetcher = entry?.modelsFetcher;
  if (providerId === "freemilk" && fetcher?.type && typeof FILTERS[fetcher.type] === "function") {
    return {
      customResolver: async (connection) => {
        const staticModels = getStaticProviderModels(providerId);
        const profile = extractFreeMilkProfile(connection);
        if (profile.direct) {
          return { models: FILTERS.freemilk(knownFreeMilkAliases(profile)), source: "profile" };
        }
        const proxy = await resolveConnectionProxyConfig(connection?.providerSpecificData || {});
        try {
          const out = await fetchFreeMilkBridgeModels({
            baseUrl: profile.baseURL,
            apiKey: profile.apiKey,
            proxyOptions: proxy,
          });
          if (out.res.ok && out.models.length > 0) {
            return { models: FILTERS.freemilk(out.models), source: "upstream" };
          }
          if (staticModels.length > 0) {
            return {
              models: staticModels,
              source: "static-fallback",
              warning: `freemilk-bridge /models returned HTTP ${out.res.status}; used static fallback.`,
            };
          }
          return { error: `Failed to fetch models: ${out.res.status}`, status: out.res.status };
        } catch (err) {
          if (staticModels.length > 0) {
            return {
              models: staticModels,
              source: "static-fallback",
              warning: `Bridge unreachable (${err?.message || "network error"}); used static fallback.`,
            };
          }
          return { error: `Failed to fetch models: ${err?.message || "network error"}`, status: 502 };
        }
      },
    };
  }
  if (fetcher?.url && fetcher?.type && typeof FILTERS[fetcher.type] === "function") {
    return {
      customResolver: async (connection) => {
        const isNoAuth = Boolean(entry?.noAuth) || connection?.authType === "none";
        const skipBearer =
          isNoAuth ||
          fetcher.type === "opencode-free" ||
          fetcher.type === "kilo-free" ||
          fetcher.type === "freepi";
        const token = connection?.providerSpecificData?.copilotToken || connection?.accessToken || connection?.apiKey || "";
        const headers = {
          "Accept": "application/json",
          "User-Agent": "aries/0.5 (models-discovery)",
          ...(fetcher.type === "opencode-free" ? { "x-opencode-client": "cli" } : {}),
          ...(!skipBearer && token ? { "Authorization": `Bearer ${token}` } : {}),
        };
        const proxy = await resolveConnectionProxyConfig(connection?.providerSpecificData || {});
        const staticModels = getStaticProviderModels(providerId);
        try {
          const response = await fetchModelsResilient(fetcher.url, { method: "GET", headers }, proxy);
          if (!response.ok) {
            const errorText = await response.text().catch(() => "");
            if (staticModels.length > 0) {
              return {
                models: staticModels,
                source: "static-fallback",
                warning: `Live catalog returned HTTP ${response.status}; used static fallback.`,
              };
            }
            return {
              error: `Failed to fetch models: ${response.status}${errorText ? ` ${errorText.slice(0, 120)}` : ""}`,
              status: response.status,
            };
          }
          const json = await response.json();
          const raw = json?.data ?? json?.models ?? json;
          const input = Array.isArray(raw) ? raw : (typeof raw === "object" && raw !== null ? [raw] : []);
          const models = FILTERS[fetcher.type](input);
          if (models.length > 0) {
            return { models, source: "upstream" };
          }
          if (staticModels.length > 0) {
            return {
              models: staticModels,
              source: "static-fallback",
              warning: "Upstream returned no models; used static fallback.",
            };
          }
          return { models: [], warning: "No upstream models returned." };
        } catch (err) {
          if (staticModels.length > 0) {
            return {
              models: staticModels,
              source: "static-fallback",
              warning: `Live upstream failed (${err?.message || "network error"}); used static fallback.`,
            };
          }
          return { error: `Failed to fetch models: ${err?.message || "network error"}`, status: 502 };
        }
      },
    };
  }
  const candidateUrl = entry?.modelsFetcher?.url || entry?.oauth?.validateUrl || entry?.validateUrl;
  if (!candidateUrl || typeof candidateUrl !== "string") return null;
  if (!/\/(models|tags)(\?.*)?$/i.test(candidateUrl)) return null;
  return createOpenAIModelsConfig(candidateUrl);
}

async function persistConnectionTier(connection, accountTier, extraFields = {}) {
  if (!connection?.id) return;
  const psd = connection.providerSpecificData || {};
  const patch = {};
  const tierLabel = accountTier?.label || accountTier?.name || accountTier?.id || null;
  if (tierLabel && psd.accountTier !== tierLabel) {
    patch.accountTier = tierLabel;
  }
  for (const [key, val] of Object.entries(extraFields)) {
    if (val !== undefined && val !== null && val !== "" && psd[key] !== val) {
      patch[key] = val;
    }
  }
  if (Object.keys(patch).length === 0) return;
  const nextPsd = { ...psd, ...patch };
  connection.providerSpecificData = nextPsd;
  try {
    await updateProviderConnection(connection.id, { providerSpecificData: nextPsd });
  } catch (err) {
    console.log("Failed to persist detected account tier:", err?.message || err);
  }
}

// Qoder shares one resolver across intl (qoder) and CN (qoder-cn); the
// credentials carry the connection's provider so qoderModels picks the right
// region's catalog endpoint, and the ids keep the provider prefix.
function buildQoderModelsResolver(providerId) {
  return {
    customResolver: async (connection) => {
      const credentials = {
        provider: providerId,
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        refreshToken: connection.refreshToken,
        email: connection.email,
        displayName: connection.displayName,
        providerSpecificData: connection.providerSpecificData || {},
      };
      let warning;
      try {
        const result = await resolveQoderModels(credentials, { forceRefresh: true });
        if (result?.models?.length) {
          return {
            models: result.models.map((m) => ({
              // Use the canonical "<providerId>/<key>" id so the dashboard
              // surfaces the same identifier the chat router expects.
              id: `${providerId}/${m.id}`,
              name: m.name,
              contextLength: m.contextLength,
              isVL: m.isVL,
              isReasoning: m.isReasoning,
              maxOutputTokens: m.maxOutputTokens,
              description: m.description,
            })),
          };
        }
        warning = "Qoder returned no models; falling back to static catalog.";
      } catch (error) {
        warning = `Failed to fetch Qoder models: ${error.message}`;
        console.log("Failed to fetch Qoder models dynamically, falling back to static:", error.message);
      }
      return { models: [], warning };
    },
  };
}

// Provider models endpoints configuration
const PROVIDER_MODELS_CONFIG = {
  "muse": {
    url: "https://api.meta.ai/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json", "x-api-version": "1.0.0" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data || [],
  },
  claude: {
    customResolver: async (connection) => {
      const isOAuth = connection.authType === "oauth" || (!connection.apiKey && !!connection.accessToken);
      const token = isOAuth ? connection.accessToken : (connection.apiKey || connection.accessToken);
      if (!token) {
        return { error: "No valid token found", status: 401 };
      }
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const headers = {
        "Anthropic-Version": "2023-06-01",
        "Content-Type": "application/json",
        ...(isOAuth
          ? {
              "Authorization": `Bearer ${token}`,
              "anthropic-beta": "oauth-2025-04-20",
            }
          : {
              "x-api-key": token,
            }),
      };

      const modelsPromise = proxyAwareFetch(
        "https://api.anthropic.com/v1/models",
        withModelTimeout({ method: "GET", headers }),
        proxy
      );
      const profilePromise = isOAuth
        ? proxyAwareFetch(
            "https://api.anthropic.com/api/oauth/profile",
            {
              method: "GET",
              headers: {
                "Authorization": `Bearer ${token}`,
                "anthropic-beta": "oauth-2025-04-20",
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
              },
              signal: AbortSignal.timeout(6000),
            },
            proxy
          ).catch(() => null)
        : Promise.resolve(null);

      const [response, profileRes] = await Promise.all([modelsPromise, profilePromise]);
      let accountTier = extractConnectionTier(connection);
      if (profileRes?.ok) {
        try {
          const profile = await profileRes.json();
          const rawTier =
            profile?.organization?.rate_limit_tier ||
            profile?.organization?.organization_type ||
            profile?.account?.subscription_type;
          const label = formatTierLabel(rawTier);
          if (label) {
            accountTier = { id: rawTier, name: rawTier, label };
            await persistConnectionTier(connection, accountTier, {
              rateLimitTier: rawTier,
            });
          }
        } catch {
          /* ignore profile parse error */
        }
      }

      if (!response.ok) {
        const errorText = await response.text();
        console.log("Error fetching models from claude:", errorText);
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }

      const data = await response.json();
      return {
        models: data.data || [],
        source: "upstream",
        accountTier,
      };
    },
  },
  gemini: {
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authQuery: "key", // Use query param for API key
    parseResponse: (data) => data.models || []
  },
  codex: {
    customResolver: async (connection) => {
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const { accessToken, refreshToken } = connection;
      if (!accessToken) {
        return { error: "No valid token found", status: 401 };
      }
      const doFetch = (bearer) =>
        proxyAwareFetch(
          CODEX_MODELS_URL,
          withModelTimeout({
            method: "GET",
            headers: {
              "Content-Type": "application/json",
              "Accept": "application/json",
              "Authorization": `Bearer ${bearer}`,
              "originator": "codex_cli_rs",
            },
          }),
          proxy
        );

      let response = await doFetch(accessToken);
      if (!response.ok && (response.status === 401 || response.status === 403) && refreshToken) {
        const refreshed = await refreshCodexToken(refreshToken);
        if (refreshed?.accessToken) {
          await updateProviderCredentials(connection.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken || refreshToken,
            expiresIn: refreshed.expiresIn,
          });
          connection.accessToken = refreshed.accessToken;
          if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
          response = await doFetch(refreshed.accessToken);
        }
      }

      const jwtTier =
        decodeJwtPlanTier(connection.accessToken) ||
        decodeJwtPlanTier(connection.idToken) ||
        extractConnectionTier(connection);
      if (jwtTier) {
        await persistConnectionTier(connection, jwtTier, { chatgptPlanType: jwtTier.id });
      }

      if (!response.ok) {
        const errorText = await response.text();
        return {
          models: [],
          warning: `Failed to fetch Codex models: ${response.status} ${errorText}`,
          accountTier: jwtTier,
        };
      }
      const data = await response.json();
      const models = parseCodexModels(data);
      return {
        models,
        source: models.length > 0 ? "upstream" : "static-fallback",
        accountTier: jwtTier,
      };
    },
  },
  antigravity: {
    customResolver: async (connection) => {
      // Live per-account catalog: loadCodeAssist reveals the account tier
      // (free / trial / standard / pro / ultra) and fetchAvailableModels
      // returns the exact model set that account is entitled to use.
      const AG_BASE_URL = "https://daily-cloudcode-pa.googleapis.com/v1internal";
      const AG_UA = "antigravity/cli/1.4.5 (aidev_client; os_type=linux; arch=x64; auth_method=consumer)";
      let token = connection.accessToken;
      const fallbackTier = extractConnectionTier(connection);
      if (!token) {
        return {
          models: getStaticProviderModels("antigravity"),
          warning: "No access token on connection; static catalog.",
          source: "static-fallback",
          accountTier: fallbackTier,
        };
      }
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const projectId = connection.projectId || connection.providerSpecificData?.projectId;
      const bodyStr = JSON.stringify(projectId ? { project: projectId } : {});
      const agPost = (endpoint, bearer) => proxyAwareFetch(
        `${AG_BASE_URL}:${endpoint}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${bearer}`,
            "User-Agent": AG_UA,
            "X-Client-Name": "antigravity",
            "X-Client-Version": "1.4.5",
          },
          body: bodyStr,
          signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
        },
        proxy
      );

      let accountTier = fallbackTier;
      try {
        let [modelsRes, tierRes] = await Promise.all([
          agPost("fetchAvailableModels", token),
          agPost("loadCodeAssist", token).catch(() => null),
        ]);

        if (!modelsRes.ok && (modelsRes.status === 401 || modelsRes.status === 403) && connection.refreshToken) {
          const refreshed = await refreshGoogleToken(
            connection.refreshToken,
            ANTIGRAVITY_CONFIG.clientId,
            ANTIGRAVITY_CONFIG.clientSecret
          );
          if (refreshed?.accessToken) {
            await updateProviderCredentials(connection.id, {
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken || connection.refreshToken,
              expiresIn: refreshed.expiresIn,
            });
            token = refreshed.accessToken;
            connection.accessToken = refreshed.accessToken;
            if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
            [modelsRes, tierRes] = await Promise.all([
              agPost("fetchAvailableModels", token),
              agPost("loadCodeAssist", token).catch(() => null),
            ]);
          }
        }

        if (tierRes?.ok) {
          try {
            const sub = await tierRes.json();
            const parsedTier = resolveAntigravityTier(sub);
            if (parsedTier) {
              accountTier = parsedTier;
              await persistConnectionTier(connection, parsedTier, {
                currentTierId: parsedTier.id,
                paidTierId: parsedTier.paidTierId,
              });
            }
          } catch {
            /* keep fallbackTier */
          }
        }

        if (modelsRes.ok) {
          const data = await modelsRes.json();
          const raw = Array.isArray(data?.models)
            ? data.models
            : (data?.models && typeof data.models === "object"
                ? Object.entries(data.models)
                    .filter(([, i]) => !i?.isInternal)
                    .map(([id, i]) => ({ id, ...i }))
                : []);
          const models = raw
            .map((item) => {
              const id = item?.id || item?.model || item?.name;
              if (!id || id.endsWith("-disabled") || item?.disabled === true) return null;
              return { id, name: item?.displayName || item?.name || id };
            })
            .filter(Boolean);
          if (models.length > 0) {
            return { models, source: "upstream", accountTier };
          }
          return {
            models: getStaticProviderModels("antigravity"),
            warning: "Upstream returned no models; static catalog.",
            source: "static-fallback",
            accountTier,
          };
        }
        return {
          models: getStaticProviderModels("antigravity"),
          warning: `Upstream ${modelsRes.status}; static catalog.`,
          source: "static-fallback",
          accountTier,
        };
      } catch (error) {
        console.log("antigravity live model fetch failed, static fallback:", error?.message);
        return {
          models: getStaticProviderModels("antigravity"),
          warning: "Live fetch failed; static catalog.",
          source: "static-fallback",
          accountTier,
        };
      }
    },
  },
  github: {
    customResolver: async (connection) => {
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      let accountTier = extractConnectionTier(connection);
      const credentials = {
        accessToken: connection.accessToken,
        refreshToken: connection.refreshToken,
        providerSpecificData: connection.providerSpecificData || {},
      };

      const modelsPromise = resolveCopilotModels(credentials, {
        forceRefresh: true,
        log: console,
        onCredentialsRefreshed: async (refreshed) => {
          if (!refreshed?.copilotToken) return;
          const nextPsd = {
            ...(connection.providerSpecificData || {}),
            copilotToken: refreshed.copilotToken,
            ...(refreshed.copilotTokenExpiresAt ? { copilotTokenExpiresAt: refreshed.copilotTokenExpiresAt } : {}),
          };
          connection.providerSpecificData = nextPsd;
          await updateProviderConnection(connection.id, { providerSpecificData: nextPsd }).catch(() => {});
        },
      }).catch(() => null);

      const usagePromise = connection.accessToken
        ? getGitHubUsage(connection.accessToken, connection.providerSpecificData || {}, proxy).catch(() => null)
        : Promise.resolve(null);

      const [result, usage] = await Promise.all([modelsPromise, usagePromise]);
      if (usage?.plan) {
        const label = formatTierLabel(usage.plan);
        if (label) {
          accountTier = { id: usage.plan, name: usage.plan, label };
          await persistConnectionTier(connection, accountTier, { copilotPlan: usage.plan });
        }
      }

      if (result?.models?.length) {
        return {
          models: result.models,
          source: "upstream",
          accountTier,
        };
      }
      return {
        models: getStaticProviderModels("github"),
        warning: "GitHub Copilot returned no live models; static catalog.",
        source: "static-fallback",
        accountTier,
      };
    },
  },
  openai: createOpenAIModelsConfig("https://api.openai.com/v1/models"),
  openrouter: createOpenAIModelsConfig("https://openrouter.ai/api/v1/models"),
  nous: {
    ...createOpenAIModelsConfig(NOUS_MODELS_URL),
    parseResponse: normalizeRoutedNousModels,
  },
  anthropic: {
    url: "https://api.anthropic.com/v1/models",
    method: "GET",
    headers: {
      "Anthropic-Version": "2023-06-01",
      "Content-Type": "application/json"
    },
    authHeader: "x-api-key",
    parseResponse: (data) => data.data || []
  },

  alicode: {
    url: "https://coding.dashscope.aliyuncs.com/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data || []
  },
  "alicode-intl": {
    url: "https://coding-intl.dashscope.aliyuncs.com/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data || []
  },
  "alims-intl": {
    url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data || []
  },
  "volcengine-ark": createOpenAIModelsConfig("https://ark.cn-beijing.volces.com/api/coding/v3/models"),
  byteplus: createOpenAIModelsConfig("https://ark.ap-southeast.bytepluses.com/api/coding/v3/models"),
  minimax: {
    customResolver: async (conn) => (await resolveMiniMaxModels(conn)) ?? {
      models: getStaticProviderModels("minimax"),
      warning: "MiniMax returned no live models; falling back to static catalog.",
    },
  },

  // OpenAI-compatible API key providers
  deepseek: createOpenAIModelsConfig("https://api.deepseek.com/models"),
  groq: createOpenAIModelsConfig("https://api.groq.com/openai/v1/models"),
  xai: createOpenAIModelsConfig("https://api.x.ai/v1/models"),
  mistral: createOpenAIModelsConfig("https://api.mistral.ai/v1/models"),
  perplexity: createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  "perplexity-agent": createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  together: createOpenAIModelsConfig("https://api.together.xyz/v1/models"),
  fireworks: createOpenAIModelsConfig("https://api.fireworks.ai/inference/v1/models"),
  cerebras: createOpenAIModelsConfig("https://api.cerebras.ai/v1/models"),
  cohere: createOpenAIModelsConfig("https://api.cohere.ai/v1/models"),
  nebius: createOpenAIModelsConfig("https://api.studio.nebius.ai/v1/models"),
  siliconflow: createOpenAIModelsConfig("https://api.siliconflow.com/v1/models"),
  hyperbolic: createOpenAIModelsConfig("https://api.hyperbolic.xyz/v1/models"),
  ollama: createOpenAIModelsConfig("https://ollama.com/api/tags"),
  // ollama-local: url resolved dynamically below via providerSpecificData.baseUrl
  nanobanana: createOpenAIModelsConfig("https://api.nanobananaapi.ai/v1/models"),
  chutes: createOpenAIModelsConfig("https://llm.chutes.ai/v1/models"),
  nvidia: createOpenAIModelsConfig("https://integrate.api.nvidia.com/v1/models"),
  assemblyai: createOpenAIModelsConfig("https://api.assemblyai.com/v1/models"),
  "vercel-ai-gateway": createOpenAIModelsConfig("https://ai-gateway.vercel.sh/v1/models"),
  // OpenAI-compatible aggregators.
  llmtr: {
    url: "https://llmtr.com/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: parseLlmtrModels,
  },
  tokenharbor: createOpenAIModelsConfig("https://tokenharbor.ai/v1/models"),
  dahl: createOpenAIModelsConfig("https://inference.dahl.global/v1/models"),
  atria: createOpenAIModelsConfig("https://api.atria-asi.ai/v1/models"),
  agnes: createOpenAIModelsConfig("https://apihub.agnes-ai.com/v1/models"),
  bai: createOpenAIModelsConfig("https://api.b.ai/v1/models"),
  kimchi: {
    customResolver: async (connection) => {
      const result = await resolveKimchiModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console });
      if (result?.models?.length) {
        return { models: result.models };
      }
      return {
        models: getStaticProviderModels("kimchi"),
        warning: "Kimchi returned no live models; falling back to static catalog.",
      };
    }
  },
  cursor: {
    customResolver: async (connection) => {
      const result = await resolveCursorModels({
        accessToken: connection.accessToken,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cursor"),
        warning: "Cursor returned no live models; falling back to static catalog.",
      };
    },
  },
  // Zed has no static catalog by design (live /models only) - same cursor
  // direct pattern: resolve with the connection's own credentials (never
  // exposed to the browser), return rich metadata, drop disabled entries.
  // Empty/failure yields an explicit warning, never a silent zero list.
  zed: {
    customResolver: async (connection) => {
      let accountTier = extractConnectionTier(connection);
      try {
        const creds = {
          accessToken: connection.accessToken,
          providerSpecificData: connection.providerSpecificData || {},
        };
        const [result, userInfo] = await Promise.all([
          resolveZedModels(creds, { config: ZED_HOSTED_CONFIG, forceRefresh: true }),
          !accountTier
            ? fetchZedAuthenticatedUser(creds, { config: ZED_HOSTED_CONFIG }).catch(() => null)
            : Promise.resolve(null),
        ]);
        const rawPlan = userInfo?.plan?.plan_v3 || userInfo?.plan?.plan || userInfo?.plan;
        if (typeof rawPlan === "string" && rawPlan.trim()) {
          const label = formatTierLabel(rawPlan);
          if (label) {
            accountTier = { id: rawPlan, name: rawPlan, label };
            await persistConnectionTier(connection, accountTier, { zedPlan: rawPlan });
          }
        }
        const models = (result?.models || [])
          .filter((m) => m && !m.isDisabled)
          .map((m) => ({
            id: m.id,
            name: m.name || m.id,
            provider: m.provider,
            contextLength: m.contextLength,
            contextLengthInMaxMode: m.contextLengthInMaxMode,
            maxOutputTokens: m.maxOutputTokens,
            supportsTools: m.supportsTools,
            supportsImages: m.supportsImages,
            supportsThinking: m.supportsThinking,
            supportsDisablingThinking: m.supportsDisablingThinking,
            supportsFastMode: m.supportsFastMode,
            supportsServerSideCompaction: m.supportsServerSideCompaction,
            supportedEffortLevels: m.supportedEffortLevels || [],
            supportsStreamingTools: m.supportsStreamingTools,
            supportsParallelToolCalls: m.supportsParallelToolCalls,
          }));
        if (models.length > 0) return { models, source: "upstream", accountTier };
        return { models: [], warning: "Zed returned no live models.", accountTier };
      } catch (error) {
        console.log("Failed to fetch Zed models dynamically:", error.message);
        return { models: [], warning: `Failed to fetch Zed models: ${error.message}`, accountTier };
      }
    },
  },

  // Cline/ClinePass share api.cline.bot/api/v1/models. The service layer already
  // handles Bearer-vs-`workos:` auth and swallows failures into null, so these follow
  // the cursor direct pattern (no refreshFn) and only differ in filtering:
  // cline returns the whole catalog verbatim, clinepass keeps cline-pass/* only.
  cline: {
    customResolver: async (connection) => {
      const result = await resolveClineModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cline"),
        warning: "Cline returned no live models; falling back to static catalog.",
      };
    },
  },
  clinepass: {
    customResolver: async (connection) => {
      const result = await resolveClinepassModels({
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
      });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("clinepass"),
        warning: "ClinePass returned no live models; falling back to static catalog.",
      };
    },
  },

  // Custom resolvers (non-OpenAI-shaped APIs / token-refresh flows)
  kiro: {
    customResolver: async (connection) => {
      const credentials = {
        accessToken: connection.accessToken,
        refreshToken: connection.refreshToken,
        providerSpecificData: connection.providerSpecificData || {}
      };
      let warning;
      try {
        const result = await resolveKiroModels(credentials, {
          log: console,
          onCredentialsRefreshed: async (refreshed) => {
            if (refreshed?.accessToken) {
              await updateProviderCredentials(connection.id, {
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken || connection.refreshToken,
                expiresIn: refreshed.expiresIn,
              });
              connection.accessToken = refreshed.accessToken;
              if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
            }
          }
        });
        if (result?.models?.length) {
          return {
            models: result.models.map((m) => ({
              id: m.id,
              name: m.name,
              upstreamModelId: m.upstreamModelId,
              contextLength: m.contextLength,
              rateMultiplier: m.rateMultiplier,
              capabilities: m.capabilities,
              description: m.description
            }))
          };
        }
        warning = "Kiro returned no models; falling back to static catalog.";
      } catch (error) {
        warning = `Failed to fetch Kiro models: ${error.message}`;
        console.log("Failed to fetch Kiro models dynamically, falling back to static:", error.message);
      }
      return { models: [], warning };
    }
  },
  qoder: buildQoderModelsResolver("qoder"),
  "qoder-cn": buildQoderModelsResolver("qoder-cn"),
  "gemini-cli": {
    customResolver: async (connection) => {
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      let token = connection.accessToken;
      let accountTier = extractConnectionTier(connection);
      if (!token) {
        return { error: "No valid token found", status: 401 };
      }

      const projectId = connection.projectId || connection.providerSpecificData?.projectId;
      const bodyStr = JSON.stringify(projectId ? { project: projectId } : {});
      const gcaHeaders = (bearer) => ({
        "Content-Type": "application/json",
        "Authorization": `Bearer ${bearer}`,
        "User-Agent": "google-api-nodejs-client/9.15.1",
        "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
      });
      const gcaPost = (url, bearer, payloadStr) =>
        proxyAwareFetch(
          url,
          withModelTimeout({
            method: "POST",
            headers: gcaHeaders(bearer),
            body: payloadStr,
          }),
          proxy
        );

      const loadBody = JSON.stringify({
        metadata: {
          ideType: "IDE_UNSPECIFIED",
          platform: "PLATFORM_UNSPECIFIED",
          pluginType: "GEMINI",
        },
      });

      let [modelsRes, tierRes] = await Promise.all([
        gcaPost(GEMINI_CLI_MODELS_URL, token, bodyStr),
        gcaPost("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", token, loadBody).catch(() => null),
      ]);

      if (!modelsRes.ok && (modelsRes.status === 401 || modelsRes.status === 403) && connection.refreshToken) {
        const refreshed = await refreshGoogleToken(
          connection.refreshToken,
          GEMINI_CONFIG.clientId,
          GEMINI_CONFIG.clientSecret
        );
        if (refreshed?.accessToken) {
          await updateProviderCredentials(connection.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken || connection.refreshToken,
            expiresIn: refreshed.expiresIn,
          });
          token = refreshed.accessToken;
          connection.accessToken = refreshed.accessToken;
          if (refreshed.refreshToken) connection.refreshToken = refreshed.refreshToken;
          [modelsRes, tierRes] = await Promise.all([
            gcaPost(GEMINI_CLI_MODELS_URL, token, bodyStr),
            gcaPost("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", token, loadBody).catch(() => null),
          ]);
        }
      }

      if (tierRes?.ok) {
        try {
          const sub = await tierRes.json();
          const parsedTier = resolveAntigravityTier(sub);
          if (parsedTier) {
            accountTier = parsedTier;
            await persistConnectionTier(connection, parsedTier, {
              currentTierId: parsedTier.id,
              paidTierId: parsedTier.paidTierId,
            });
          }
        } catch {
          /* keep stored tier */
        }
      }

      if (modelsRes.ok) {
        const data = await modelsRes.json();
        const models = parseGeminiCliModels(data);
        if (models.length > 0) {
          return { models, source: "upstream", accountTier };
        }
      }
      const errText = await modelsRes.text().catch(() => "");
      return {
        models: [],
        warning: `Failed to fetch Gemini CLI models: ${modelsRes.status} ${errText}`.trim(),
        accountTier,
      };
    },
  },
  "grok-cli": {
    customResolver: async (connection) => {
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const result = await resolveGrokCliModels({
        ...connection,
        connectionId: connection.id,
      }, {
        log: console,
        proxyOptions: {
          connectionProxyEnabled: proxy.connectionProxyEnabled === true,
          connectionProxyUrl: proxy.connectionProxyUrl || "",
          connectionNoProxy: proxy.connectionNoProxy || "",
          vercelRelayUrl: proxy.vercelRelayUrl || "",
          strictProxy: proxy.strictProxy === true,
        },
        onCredentialsRefreshed: async (refreshed) => {
          await updateProviderCredentials(connection.id, {
            ...refreshed,
            existingProviderSpecificData: connection.providerSpecificData || {},
          });
        },
      });
      if (result.models.length) return result;
      return {
        models: getStaticProviderModels("grok-cli"),
        warning: result.warning || "Grok CLI returned no live models; using static catalog.",
      };
    },
  },
  "ollama-local": {
    customResolver: async (connection) => {
      const url = `${resolveOllamaLocalHost(connection)}/api/tags`;
      const response = await fetch(url, {
        method: "GET",
        headers: { "Content-Type": "application/json" }
      });
      if (!response.ok) {
        const errorText = await response.text();
        console.log("Error fetching models from ollama-local:", errorText);
        return { error: `Failed to fetch models: ${response.status}`, status: response.status };
      }
      const data = await response.json();
      return { models: parseOpenAIStyleModels(data) };
    }
  },
  "gemini-web": {
    customResolver: async (connection) => {
      const cookie = connection.apiKey || connection.accessToken || "";
      if (!cookie) return { models: [], warning: "Missing Gemini Web cookie" };
      let proxyOptions = null;
      try { proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {}); } catch {}
      const result = await fetchGeminiWebModels(cookie, { proxyOptions, connectionId: connection.id });
      if (result?.models?.length) {
        const withAuto = result.models.some((m) => m.id === "gemini-auto")
          ? result.models
          : [{ id: "gemini-auto", name: "Gemini Auto (Account Default)", contextLength: 1048576 }, ...result.models];
        return { models: withAuto.map((m) => ({ contextLength: 1048576, ...m })) };
      }
      return { models: [], warning: result?.warning || result?.error || "Gemini Web catalog unavailable; using static catalog." };
    }
  },
  "chatgpt-web": {
    customResolver: async (connection) => {
      const credential = connection.apiKey || connection.accessToken || "";
      if (!credential) return { error: "No valid ChatGPT Web session cookie found", status: 401 };
      let proxyOptions = null;
      try { proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {}); } catch {}
      const result = await fetchChatGptWebModels(credential, { proxyOptions, connectionId: connection.id, signal: AbortSignal.timeout(12000) });
      if (result?.models?.length) return { models: result.models };
      return { models: [], warning: result?.error || "ChatGPT Web live model catalog unavailable; using static catalog." };
    }
  }
};

/**
 * GET /api/providers/[id]/models - Get models list from provider
 */
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);

    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    if (isOpenAICompatibleProvider(connection.provider)) {
      let baseUrl = connection.providerSpecificData?.baseUrl;
      if (!baseUrl) {
        const node = await getProviderNodeById(connection.provider);
        baseUrl = node?.baseUrl;
      }
      if (!baseUrl) {
        return NextResponse.json({ error: "No base URL configured for OpenAI compatible provider" }, { status: 400 });
      }
      const normalizedBaseUrl = baseUrl.replace(/\/$/, "").replace(/\/(chat\/completions|responses)$/i, "");
      const url = `${normalizedBaseUrl}/models`;
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const response = await fetchModelsResilient(
        url,
        {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "aries/0.5 (models-discovery)",
            ...(connection.apiKey ? { "Authorization": `Bearer ${connection.apiKey}` } : {}),
          },
        },
        proxy
      );

      if (!response.ok) {
        const errorText = await response.text();
        console.log(`Error fetching models from ${connection.provider}:`, errorText);
        return NextResponse.json(
          { error: `Failed to fetch models: ${response.status}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const rawList = Array.isArray(data) ? data : (data.data || data.models || data.results || []);
      const models = rawList.map((m) => {
        if (typeof m === "string") return { id: m, name: m };
        const id = m?.id || m?.name || m?.model;
        return { id, name: m?.display_name || m?.displayName || m?.name || id };
      }).filter((m) => Boolean(m.id));

      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        authType: resolveConnectionAuthType(connection),
        accountLabel: connection.name || connection.email || connection.displayName || connection.id,
        accountTier: extractConnectionTier(connection),
        source: "upstream",
        models
      });
    }

    if (isAnthropicCompatibleProvider(connection.provider)) {
      let baseUrl = connection.providerSpecificData?.baseUrl;
      if (!baseUrl) {
        const node = await getProviderNodeById(connection.provider);
        baseUrl = node?.baseUrl;
      }
      if (!baseUrl) {
        return NextResponse.json({ error: "No base URL configured for Anthropic compatible provider" }, { status: 400 });
      }

      baseUrl = baseUrl.replace(/\/$/, "");
      if (baseUrl.endsWith("/messages")) {
        baseUrl = baseUrl.slice(0, -9);
      }

      const url = `${baseUrl}/models`;
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      const response = await fetchModelsResilient(
        url,
        {
          method: "GET",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "aries/0.5 (models-discovery)",
            "anthropic-version": "2023-06-01",
            ...(connection.apiKey ? {
              "x-api-key": connection.apiKey,
              "Authorization": `Bearer ${connection.apiKey}`,
            } : {}),
          },
        },
        proxy
      );

      if (!response.ok) {
        const errorText = await response.text();
        console.log(`Error fetching models from ${connection.provider}:`, errorText);
        return NextResponse.json(
          { error: `Failed to fetch models: ${response.status}` },
          { status: response.status }
        );
      }

      const data = await response.json();
      const rawList = Array.isArray(data) ? data : (data.data || data.models || data.results || []);
      const models = rawList.map((m) => {
        if (typeof m === "string") return { id: m, name: m };
        const id = m?.id || m?.name || m?.model;
        return { id, name: m?.display_name || m?.displayName || m?.name || id };
      }).filter((m) => Boolean(m.id));

      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        authType: resolveConnectionAuthType(connection),
        accountLabel: connection.name || connection.email || connection.displayName || connection.id,
        accountTier: extractConnectionTier(connection),
        source: "upstream",
        models
      });
    }

    const config = PROVIDER_MODELS_CONFIG[connection.provider] || getRegistryModelsConfig(connection.provider);
    if (!config) {
      const staticModels = getStaticProviderModels(connection.provider);
      if (staticModels.length > 0) {
        return NextResponse.json({
          provider: connection.provider,
          connectionId: connection.id,
          authType: resolveConnectionAuthType(connection),
          accountLabel: connection.name || connection.email || connection.displayName || connection.id,
          accountTier: extractConnectionTier(connection),
          source: "static-fallback",
          warning: `Provider ${connection.provider} has no live /models endpoint; used built-in catalog.`,
          models: staticModels,
        });
      }
      return NextResponse.json(
        { error: `Provider ${connection.provider} does not support models listing` },
        { status: 400 }
      );
    }

    // Config-driven custom resolver path (OAuth refresh, non-OpenAI shape, etc.)
    if (typeof config.customResolver === "function") {
      const ctrl = new AbortController();
      const guard = setTimeout(() => ctrl.abort(), MODELS_TIMEOUT_MS);
      let result;
      try {
        result = await Promise.race([
          config.customResolver(connection, { signal: ctrl.signal }),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Object.assign(new Error("Model list fetch timed out"), { name: "TimeoutError" })),
              MODELS_TIMEOUT_MS
            )
          ),
        ]);
      } finally {
        clearTimeout(guard);
      }
      if (result.error) {
        return NextResponse.json({ error: result.error }, { status: result.status || 500 });
      }
      const inferredSource = result.source || (result.warning && /static/i.test(result.warning) ? "static-fallback" : "upstream");
      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        authType: resolveConnectionAuthType(connection),
        accountLabel: connection.name || connection.email || connection.displayName || connection.id,
        accountTier: result.accountTier || extractConnectionTier(connection),
        source: inferredSource,
        models: result.models,
        ...(result.warning ? { warning: result.warning } : {})
      });
    }

    // Get auth token (allow empty token for noAuth providers)
    const isNoAuthProvider = Boolean(AI_PROVIDERS?.[connection.provider]?.noAuth) || connection.authType === "none";
    const token = connection.providerSpecificData?.copilotToken || connection.accessToken || connection.apiKey || "";
    if (!token && !isNoAuthProvider) {
      return NextResponse.json({ error: "No valid token found" }, { status: 401 });
    }

    // Build request URL
    let url = config.url;
    if (config.authQuery && token) {
      const sep = url.includes("?") ? "&" : "?";
      url += `${sep}${config.authQuery}=${encodeURIComponent(token)}`;
    }

    // Build headers
    const headers = { ...config.headers };
    if (config.authHeader && !config.authQuery && token) {
      headers[config.authHeader] = (config.authPrefix || "") + token;
    }

    // Make request (proxy-aware with direct fallback so dead proxy pools do not break discovery)
    const fetchOptions = {
      method: config.method,
      headers
    };

    if (config.body && config.method === "POST") {
      fetchOptions.body = JSON.stringify(config.body);
    }

    const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    const response = await fetchModelsResilient(url, fetchOptions, proxy);

    if (!response.ok) {
      const errorText = await response.text();
      console.log(`Error fetching models from ${connection.provider}:`, errorText);
      return NextResponse.json(
        { error: `Failed to fetch models: ${response.status}` },
        { status: response.status }
      );
    }

    const data = await response.json();
    const models = config.parseResponse(data);

    return NextResponse.json({
      provider: connection.provider,
      connectionId: connection.id,
      authType: resolveConnectionAuthType(connection),
      accountLabel: connection.name || connection.email || connection.displayName || connection.id,
      accountTier: extractConnectionTier(connection),
      source: "upstream",
      models
    });
  } catch (error) {
    if (error?.name === "TimeoutError") {
      return NextResponse.json(
        { error: `The provider did not answer within ${MODELS_TIMEOUT_MS / 1000} seconds` },
        { status: 504 }
      );
    }
    console.log("Error fetching provider models:", error);
    return NextResponse.json({ error: error?.message ? `Failed to fetch models: ${error.message}` : "Failed to fetch models" }, { status: 500 });
  }
}
