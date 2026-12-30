import { getProviderConnections, getProviderConnectionById, validateApiKey, updateProviderConnection, getSettings, getProxyPools } from "@/lib/localDb";
import { resolveConnectionProxyConfig, pickProxyPoolId, quarantineProxy, isProxyQuarantined } from "@/lib/network/connectionProxy";
import { isProxyUrlDead } from "@/lib/network/residentialProxyEngine.js";
import { formatRetryAfter, checkFallbackError, isModelLockActive, buildModelLockUpdate, getEarliestModelLockUntil, isFreePiCreditOrCapError, isFreePiFreeBypass, MODEL_LOCK_PREFIX, MODEL_LOCK_ALL } from "open-sse/services/accountFallback.js";
import { MAX_RATE_LIMIT_COOLDOWN_MS } from "open-sse/config/errorConfig.js";
import { getAzureDeploymentPool } from "open-sse/providers/azureDeployment.js";
import { resolveProviderId, FREE_PROVIDERS, FREE_TIER_PROVIDERS, AI_PROVIDERS } from "@/shared/constants/providers.js";
import { getAntigravityQuotaCache, getAntigravityModelQuota } from "./antigravityQuota.js";
import { getConsistentMachineIdSync } from "@/shared/utils/machineId";
import { resolveAgyTransport } from "open-sse/executors/agyCliExecutor.js";
import { isFreePiApiKeyConnection, isFreePiApiKeySupportedModel } from "open-sse/executors/freepi.js";
import { getAffinityConnectionId, setAffinityConnection, touchAffinity, clearAffinity, hydrateAffinity } from "./conversationAffinity.js";
import { tripCircuitBreaker, isCircuitBreakerOpen, recordCircuitSuccess } from "./circuitBreaker.js";
import { cooldownRegistry } from "./cooldownRegistry.js";
import { callerFingerprint, rememberServed, servedForThread } from "./callerSticky.js";
import { recoverCodexRateLimitLocks } from "./codexQuotaRecovery.js";
import { recoverClaudeRateLimitLocks, isClaudeUsageAvailable } from "./claudeQuotaRecovery.js";

const RATE_LIMIT_RECOVERY = {
  codex: recoverCodexRateLimitLocks,
  claude: recoverClaudeRateLimitLocks,
};

export { apiKeyGateFailure, shouldLogAuthFailure } from "./keyGate.js";
import * as log from "../utils/logger.js";

// Throttled lastUsedAt telemetry write (PR #33/#36: avoids SQLite write churn per turn).
const TOUCH_INTERVAL_MS = Math.max(0, Number(process.env.XR_CONNECTION_TOUCH_MS ?? 5000) || 0);
const touchedAt = new Map();

function touchConnection(connection) {
  if (!connection?.id) return;
  if (TOUCH_INTERVAL_MS > 0) {
    const now = Date.now();
    const last = touchedAt.get(connection.id) || 0;
    if (now - last < TOUCH_INTERVAL_MS) return;
    touchedAt.set(connection.id, now);
    if (touchedAt.size > 2000) touchedAt.clear();
  }
  updateProviderConnection(connection.id, { lastUsedAt: new Date().toISOString() })
    .catch((err) => log.warn("AUTH", `lastUsedAt touch failed for ${connection.id?.slice(0, 8)}: ${err.message}`));
}
const FREE_PI_ROUND_ROBIN_WARNED = new Set();

// Atomic in-memory parallel round-robin & active in-flight slot tracking so concurrent bursts
// across old and new keys/accounts never collide on stale DB timestamps or block on SQLite writes.
const RR_CURSOR_BY_PROVIDER = new Map();
const STICKY_USAGE_BY_PROVIDER = new Map();
const ACTIVE_SLOTS_BY_CONN = new Map();
const SLOT_LEASE_TTL_MS = 90 * 1000;

function getActiveConnLoad(connId) {
  const list = ACTIVE_SLOTS_BY_CONN.get(connId);
  if (!list || list.length === 0) return 0;
  const now = Date.now();
  const valid = list.filter((exp) => exp > now);
  if (valid.length === 0) ACTIVE_SLOTS_BY_CONN.delete(connId);
  else if (valid.length !== list.length) ACTIVE_SLOTS_BY_CONN.set(connId, valid);
  return valid.length;
}

function claimConnSlot(connId) {
  if (!connId) return;
  const now = Date.now();
  const prev = (ACTIVE_SLOTS_BY_CONN.get(connId) || []).filter((exp) => exp > now);
  prev.push(now + SLOT_LEASE_TTL_MS);
  ACTIVE_SLOTS_BY_CONN.set(connId, prev);
  if (ACTIVE_SLOTS_BY_CONN.size > 4000) {
    for (const [k, v] of ACTIVE_SLOTS_BY_CONN.entries()) {
      if (!v.some((exp) => exp > now)) ACTIVE_SLOTS_BY_CONN.delete(k);
    }
  }
}

export function releaseConnectionSlot(connId) {
  const list = ACTIVE_SLOTS_BY_CONN.get(connId);
  if (!list || list.length === 0) return;
  list.shift();
  if (list.length === 0) ACTIVE_SLOTS_BY_CONN.delete(connId);
}

function interleaveOldAndNew(connections) {
  const n = connections.length;
  if (n <= 2) return connections;
  const healthy = [];
  const rest = [];
  for (const c of connections) {
    const clean = !c.lastError && c.testStatus !== "error" && c.testStatus !== "unavailable" && c.testStatus !== "needs_reauth" && c.testStatus !== "expired";
    if (clean) {
      healthy.push(c);
    } else {
      rest.push(c);
    }
  }
  const interleave = (arr) => {
    const m = arr.length;
    if (m <= 2) return arr;
    const out = [];
    let l = 0;
    let r = m - 1;
    while (l <= r) {
      out.push(arr[l++]);
      if (l <= r) out.push(arr[r--]);
    }
    return out;
  };
  return [...interleave(healthy), ...interleave(rest)];
}

function pickParallelRoundRobin(providerKey, availableConnections) {
  const ordered = interleaveOldAndNew(availableConnections);
  const n = ordered.length;
  if (n === 0) return null;
  if (n === 1) {
    claimConnSlot(ordered[0].id);
    return ordered[0];
  }
  const start = (RR_CURSOR_BY_PROVIDER.get(providerKey) || 0) % n;
  let bestIdx = start;
  let bestLoad = Infinity;
  for (let offset = 0; offset < n; offset++) {
    const idx = (start + offset) % n;
    const load = getActiveConnLoad(ordered[idx].id);
    if (load < bestLoad) {
      bestLoad = load;
      bestIdx = idx;
      if (load === 0) break;
    }
  }
  RR_CURSOR_BY_PROVIDER.set(providerKey, (bestIdx + 1) % n);
  const chosen = ordered[bestIdx];
  claimConnSlot(chosen.id);
  return chosen;
}

// Per-provider mutex map so parallel requests across distinct providers never serialize globally
const PROVIDER_SELECTION_MUTEXES = new Map();
function acquireProviderMutex(providerKey) {
  const key = String(providerKey || "default");
  const prev = PROVIDER_SELECTION_MUTEXES.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => { release = resolve; });
  PROVIDER_SELECTION_MUTEXES.set(key, next);
  return { prev, release: () => { release(); if (PROVIDER_SELECTION_MUTEXES.get(key) === next) PROVIDER_SELECTION_MUTEXES.delete(key); } };
}

let cachedActivePools = null;
let cachedActivePoolsAt = 0;
async function getCachedActiveProxyPools() {
  const now = Date.now();
  if (cachedActivePools && now - cachedActivePoolsAt < 5000) return cachedActivePools;
  const pools = await getProxyPools({ isActive: true });
  cachedActivePools = pools;
  cachedActivePoolsAt = Date.now();
  return pools;
}

const GITHUB_MONTHLY_USAGE_LIMIT = "you've reached your additional usage limit for your plan";

function githubMonthlyResetMs(status, errorText, provider) {
  if (resolveProviderId(provider) !== "github" || Number(status) !== 402) return null;
  if (!String(errorText || "").toLowerCase().includes(GITHUB_MONTHLY_USAGE_LIMIT)) return null;
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
}

/**
 * Get provider credentials from localDb
 * Filters out unavailable accounts and returns the selected account based on strategy
 * @param {string} provider - Provider name
 * @param {Set<string>|string|null} excludeConnectionIds - Connection ID(s) to exclude (for retry with next account)
 * @param {string|null} model - Model name for per-model rate limit filtering
 */
export async function getProviderCredentials(provider, excludeConnectionIds = null, model = null, options = {}) {
  const credentials = await selectProviderCredentials(provider, excludeConnectionIds, model, options);
  const providerId = resolveProviderId(provider);
  const recoverRateLimitLocks = RATE_LIMIT_RECOVERY[providerId];
  if (!recoverRateLimitLocks) return credentials;
  if (!credentials?.allRateLimited) {
    recoverRateLimitLocks(providerId, model);
    return credentials;
  }
  if (!await recoverRateLimitLocks(providerId, model)) return credentials;
  return selectProviderCredentials(provider, excludeConnectionIds, model, options);
}

async function selectProviderCredentials(provider, excludeConnectionIds = null, model = null, options = {}) {
  // Pins are restored from the database at boot. Awaiting here (resolved after first
  // call) keeps the first request after a restart on its owning account.
  await hydrateAffinity();

  // Normalize to Set for consistent handling
  const excludeSet = excludeConnectionIds instanceof Set
    ? excludeConnectionIds
    : (excludeConnectionIds ? new Set([excludeConnectionIds]) : new Set());
  const preferredConnectionId = options?.preferredConnectionId || null;
  const conversationKey = options?.conversationKey || null;
  const requestedModel = options?.requestedModel || model;
  const body = options?.body || null;
  const _turnCount = Array.isArray(body?.messages) ? body.messages.length : Array.isArray(body?.input) ? body.input.length : 0;
  const callerKey = callerFingerprint(options?.apiKey);
  const isContinuation = _turnCount >= 3;
  // Acquire per-provider mutex to prevent race conditions without blocking other providers
  const { prev: currentMutex, release: resolveMutex } = acquireProviderMutex(resolveProviderId(provider));

  try {
    await currentMutex;

    // Resolve alias to provider ID (e.g., "kc" -> "kilocode")
    const providerId = resolveProviderId(provider);

    // Inject a virtual connection for no-auth free providers (with optional proxy pool from settings)
    const isNoAuth =
      providerId === "opencode" ||
      providerId === "ovh" ||
      providerId === "venice" ||
      Boolean(FREE_PROVIDERS[providerId]?.noAuth) ||
      Boolean(FREE_TIER_PROVIDERS[providerId]?.noAuth) ||
      Boolean(AI_PROVIDERS[providerId]?.noAuth);

    if (isNoAuth) {
      if (excludeSet.has("noauth")) return null;
      const settings = await getSettings();
      const override = (settings.providerStrategies || {})[providerId] || {};
      const strategy = override.rotateStrategy || "none";
      const isAllPools = override.proxyPoolId === "__all__";
      const explicitNone = override.proxyPoolId === "__none__" && strategy === "none";
      const isDirectBlocked = () =>
        excludeSet.has("noauth-direct") ||
        (requestedModel ? cooldownRegistry.isCooling(`noauth-direct|${providerId}|${requestedModel}`) : false) ||
        cooldownRegistry.isCooling(`noauth-direct|${providerId}`);
      const makeDirectConn = () => ({
        id: "noauth-direct",
        connectionId: "noauth-direct",
        connectionName: "Public (Direct)",
        isActive: true,
        accessToken: "public",
        providerSpecificData: {
          connectionProxyEnabled: false,
          connectionProxyUrl: "",
          connectionNoProxy: "",
          connectionProxyPoolId: null,
          vercelRelayUrl: "",
        },
      });
      const pickNextResiGwConn = (maxTries = 12) => {
        if (providerId === "venice" || providerId === "local-device") return null;
        for (let gwTry = 1; gwTry <= maxTries; gwTry++) {
          const gwConnId = `noauth-resi-gw:${gwTry}`;
          if (!excludeSet.has(gwConnId)) {
            return {
              id: gwConnId,
              connectionId: gwConnId,
              connectionName: `Public (Resi-GW #${gwTry})`,
              isActive: true,
              accessToken: "public",
              providerSpecificData: {
                connectionProxyEnabled: true,
                connectionProxyUrl: process.env.RESI_GATEWAY_URL || "http://127.0.0.1:20188",
                connectionNoProxy: "127.0.0.1,localhost,",
                connectionProxyPoolId: null,
                vercelRelayUrl: "",
              },
            };
          }
        }
        return null;
      };
      const pickNextPoolId = async (maxPoolTries = Infinity) => {
        const noauthProxyTries = [...excludeSet].filter(id => String(id).startsWith("noauth-proxy:")).length;
        if (Number.isFinite(maxPoolTries) && noauthProxyTries >= maxPoolTries) return null;
        const allPools = await getCachedActiveProxyPools();
        const pinOnly = !isAllPools && override.pinPoolIdsOnly === true && Array.isArray(override.proxyPoolIds) && override.proxyPoolIds.length > 0;
        const allowedPoolIds = pinOnly ? new Set(override.proxyPoolIds) : null;
        const preferredPoolIds = new Set(Array.isArray(override.proxyPoolIds) ? override.proxyPoolIds : []);
        if (override.proxyPoolId && !["__none__", "__all__", "resi-gw-20188"].includes(override.proxyPoolId)) {
          preferredPoolIds.add(override.proxyPoolId);
        }
        const isSharedRelay = (u = "") => /:(62000|42000)$/i.test(String(u).trim());
        const sortedPools = [...allPools]
          .filter(p => {
            if (!p.proxyUrl) return false;
            if (p.testStatus && p.testStatus !== "active" && p.testStatus !== "working") return false;
            if (isProxyUrlDead(p.proxyUrl)) return false;
            if (!/:\d{2,5}$/.test(String(p.proxyUrl).trim())) return false;
            if (allowedPoolIds && !allowedPoolIds.has(p.id)) return false;
            if ((providerId === "kilo-free" || providerId === "opencode" || providerId === "ovh" || providerId === "gptme") && /^socks5h?:\/\/127\.0\.0\.1:40000/i.test(p.proxyUrl) && override.proxyPoolId !== "warp-local-40000") return false;
            return true;
          })
          .sort((a, b) => {
            const la = a.latencyMs || 9999;
            const lb = b.latencyMs || 9999;
            const fa = la < 3500 ? 0 : 1;
            const fb = lb < 3500 ? 0 : 1;
            if (fa !== fb) return fa - fb;
            const pa = preferredPoolIds.has(a.id) ? 0 : 1;
            const pb = preferredPoolIds.has(b.id) ? 0 : 1;
            if (pa !== pb) return pa - pb;
            const sa = isSharedRelay(a.proxyUrl) ? 1 : 0;
            const sb = isSharedRelay(b.proxyUrl) ? 1 : 0;
            if (sa !== sb) return sa - sb;
            return la - lb;
          });
        const poolIds = sortedPools.map(p => p.id);
        const eligiblePoolIds = poolIds.filter(id => !excludeSet.has(`noauth-proxy:${id}`) && !isProxyQuarantined(id, providerId) && !isProxyQuarantined(id));
        if (eligiblePoolIds.length === 0) return null;
        const rotStrategy = strategy !== "none" ? strategy : "round-robin";
        return pickProxyPoolId(eligiblePoolIds, rotStrategy, providerId) || eligiblePoolIds[0];
      };

      const hasProxyConfigured = !explicitNone && (isAllPools || Boolean(override.proxyPoolId && override.proxyPoolId !== "__none__") || strategy !== "none" || !["local-device", "edge-tts", "google-tts", "searxng"].includes(providerId));
      let pickedId = null;

      if (hasProxyConfigured) {
        if (providerId === "venice") {
          if (!excludeSet.has("noauth-proxy:warp-local-40000") && !isProxyQuarantined("warp-local-40000", providerId)) {
            pickedId = "warp-local-40000";
          } else if (!isDirectBlocked()) {
            return makeDirectConn();
          } else {
            pickedId = await pickNextPoolId(6);
            if (!pickedId) return null;
          }
        } else if (providerId === "kilo-free") {
          // Try a burst of fast pools, test Direct if still failing, then continue rotating all remaining active pools unlimited
          const triedPools = [...excludeSet].filter(id => String(id).startsWith("noauth-proxy:")).length;
          if (triedPools >= 4 && !isDirectBlocked()) {
            return makeDirectConn();
          }
          pickedId = await pickNextPoolId(6);
          if (!pickedId) {
            if (!isDirectBlocked()) return makeDirectConn();
            const gwConn = pickNextResiGwConn(4);
            if (gwConn) return gwConn;
            return null;
          }
        } else if (override.proxyPoolId === "resi-gw-20188") {
          const gwConn = pickNextResiGwConn(4);
          if (gwConn) return gwConn;
          pickedId = await pickNextPoolId(6);
          if (!pickedId) {
            if (isDirectBlocked()) return null;
            return makeDirectConn();
          }
        } else {
          pickedId = await pickNextPoolId(providerId === "opencode" ? 12 : 6);
          if (!pickedId) {
            const gwConn = pickNextResiGwConn(4);
            if (gwConn) return gwConn;
            if (isDirectBlocked()) return null;
            return makeDirectConn();
          }
        }
      } else {
        if (!isDirectBlocked()) {
          return makeDirectConn();
        }
        const gwConn = pickNextResiGwConn(4);
        if (gwConn) return gwConn;
        if (!["local-device", "edge-tts", "google-tts", "searxng", "venice"].includes(providerId)) {
          pickedId = await pickNextPoolId(6);
        }
        if (!pickedId) return null;
      }

            const resolvedProxy = await resolveConnectionProxyConfig({ proxyPoolId: pickedId });
            // Special rule: opencode should NEVER be forced to vercel-relay unless explicitly configured
            // Cloudflare blocks Vercel server IP ranges from accessing OpenCode free models
            if (providerId === "opencode" && resolvedProxy.vercelRelayUrl) {
            resolvedProxy.vercelRelayUrl = "";
            }

            const hasProxy = Boolean(resolvedProxy.connectionProxyUrl || resolvedProxy.vercelRelayUrl);
            if (!hasProxy) {
              for (let gwTry = 1; gwTry <= 5; gwTry++) {
                const gwConnId = `noauth-resi-gw:${gwTry}`;
                if (!excludeSet.has(gwConnId)) {
                  return {
                    id: gwConnId,
                    connectionId: gwConnId,
                    connectionName: `Public (Resi-GW #${gwTry})`,
                    isActive: true,
                    accessToken: "public",
                    providerSpecificData: {
                      connectionProxyEnabled: true,
                      connectionProxyUrl: process.env.RESI_GATEWAY_URL || "http://127.0.0.1:20188",
                      connectionNoProxy: "127.0.0.1,localhost,",
                      connectionProxyPoolId: null,
                      vercelRelayUrl: "",
                    },
                  };
                }
              }
              if (excludeSet.has("noauth-direct")) return null;
            }
            const connId = hasProxy ? `noauth-proxy:${pickedId}` : "noauth-direct";

            return {
            id: connId,
            connectionId: connId,
            connectionName: hasProxy ? "Public (Proxy)" : "Public (Direct)",
            isActive: true,
            accessToken: "public",
            providerSpecificData: {
            connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
            connectionProxyUrl: resolvedProxy.connectionProxyUrl,
            connectionNoProxy: resolvedProxy.connectionNoProxy,
            connectionProxyPoolId: resolvedProxy.proxyPoolId || pickedId || null,
            vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
            },
            };
    }

    const connections = await getProviderConnections({ provider: providerId, isActive: true });
    log.debug("AUTH", `${provider} | total connections: ${connections.length}, excludeIds: ${excludeSet.size > 0 ? [...excludeSet].join(",") : "none"}, model: ${model || "any"}`);

    if (connections.length === 0) {
      if (providerId === "antigravity" && resolveAgyTransport(null) === "acp") {
        if (
          excludeSet.has("agy-cli") ||
          cooldownRegistry.isCooling("agy-cli") ||
          (model && cooldownRegistry.isCooling(`agy-cli|${model}`))
        ) {
          return null;
        }
        return {
          id: "agy-cli",
          connectionId: "agy-cli",
          connectionName: "agy CLI (ACP)",
          isActive: true,
          accessToken: "agy-cli",
          providerSpecificData: { transport: "acp" },
        };
      }
      log.warn("AUTH", `No credentials for ${provider}`);
      return null;
    }

    // Antigravity quota cache is lazy: only populated after that account returns 409/429.
    const isAntigravity = providerId === "antigravity";
    const antigravityQuotaCache = isAntigravity && model ? getAntigravityQuotaCache() : null;
    const isAzureDeployment = providerId === "azure" && model;
    const azurePoolOwnsModel = isAzureDeployment && connections.some((conn) =>
      getAzureDeploymentPool(conn.providerSpecificData).includes(model));

    // Filter out model-locked, excluded, circuit-broken, cooldown-quarantined, and Antigravity quota-exhausted connections.
    const availableConnections = connections.filter(c => {
      if (excludeSet.has(c.id)) return false;
      if (isModelLockActive(c, model, providerId)) return false;
      const bypassAccountBillingLock = isFreePiFreeBypass(c, providerId, model);
      if (!bypassAccountBillingLock && isCircuitBreakerOpen(c.id)) return false;
      if (!bypassAccountBillingLock && cooldownRegistry.isCooling(c.id)) return false;
      if (model && cooldownRegistry.isCooling(`${c.id}|${model}`)) return false;
      if (isAzureDeployment) {
        const data = c.providerSpecificData;
        if (data?.deploymentMode === "pool" && !getAzureDeploymentPool(data).includes(model)) return false;
        if (data?.deploymentMode !== "pool" && azurePoolOwnsModel && data?.deployment !== model) return false;
      }
      const enabled = c.providerSpecificData?.enabledModels;
      if (providerId === "codex" && Array.isArray(enabled) && enabled.length && requestedModel && !enabled.includes(requestedModel)) return false;
      if (resolveProviderId(providerId) === "freepi" && model && isFreePiApiKeyConnection(c) && !isFreePiApiKeySupportedModel(model)) return false;
      // Antigravity: skip if live quota exhausted for this model
      if (isAntigravity && model && antigravityQuotaCache) {
        const cachedQuotas = antigravityQuotaCache.get(c.id);
        const quota = getAntigravityModelQuota(cachedQuotas, model);
        if (quota && quota.remainingPercentage <= 0 && quota.resetAt && new Date(quota.resetAt).getTime() > Date.now()) {
          const account = c.id?.slice(0, 8) || "unknown";
          log.info("AG_QUOTA", `${account} | CACHE_BLOCK ${model} — skip upstream until ${quota.resetAt}`);
          return false;
        }
      }
      return true;
    });

    log.debug("AUTH", `${provider} | available: ${availableConnections.length}/${connections.length}`);
    connections.forEach(c => {
      const excluded = excludeSet.has(c.id);
      const locked = isModelLockActive(c, model, providerId);
      if (excluded || locked) {
        const lockUntil = getEarliestModelLockUntil(c);
        log.debug("AUTH", `  → ${c.id?.slice(0, 8)} | ${excluded ? "excluded" : ""} ${locked ? `modelLocked(${model}) until ${lockUntil}` : ""}`);
      }
    });

    if (availableConnections.length === 0) {
      // Find earliest persistent lock or lazy Antigravity quota-cache reset for retry timing.
      const lockedConns = connections.filter(c => isModelLockActive(c, model, providerId));
      const expiries = lockedConns.map(c => getEarliestModelLockUntil(c)).filter(Boolean);
      if (isAntigravity && model && antigravityQuotaCache) {
        connections.forEach((c) => {
          const cachedQuotas = antigravityQuotaCache.get(c.id);
          const quota = getAntigravityModelQuota(cachedQuotas, model);
          const resetAt = quota?.resetAt;
          if (resetAt && new Date(resetAt).getTime() > Date.now()) expiries.push(resetAt);
        });
      }
      const earliest = expiries.sort()[0] || null;
      if (earliest) {
        const earliestConn = lockedConns[0];
        log.warn("AUTH", `${provider} | all ${connections.length} accounts locked for ${model || "all"} (${formatRetryAfter(earliest)}) | lastError=${earliestConn?.lastError?.slice(0, 50)}`);
        return {
          allRateLimited: true,
          retryAfter: earliest,
          retryAfterHuman: formatRetryAfter(earliest),
          lastError: earliestConn?.lastError || null,
          lastErrorCode: earliestConn?.errorCode || null
        };
      }
      log.warn("AUTH", `${provider} | all ${connections.length} accounts unavailable`);
      return null;
    }

    const settings = await getSettings();
    // Per-provider strategy overrides global setting
    const providerOverride = (settings.providerStrategies || {})[providerId] || {};
    const strategy = providerOverride.fallbackStrategy || settings.fallbackStrategy || "fill-first";

    let connection;
    // Pin to preferred connection if specified and available
    if (preferredConnectionId) {
      connection = availableConnections.find((c) => c.id === preferredConnectionId);
      if (connection) {
        log.info("AUTH", `${provider} | pinned to ${connection.id?.slice(0, 8)} (${connection.name || connection.email || "unnamed"})`);
      }
    }

    // Cache-Aware Conversation Affinity (KV prompt-cache hit preservation)
    const allowAffinity = settings.cacheAffinityEnabled !== false && providerOverride.disableCacheAffinity !== true;
    if (!connection && conversationKey && allowAffinity) { // freepi: sticky for multi-turn conversations (prevents conversation_pin churn), least-loaded for new/single turns
      const affinityId = getAffinityConnectionId(providerId, conversationKey);
      if (affinityId) {
        const affinityConn = availableConnections.find((c) => c.id === affinityId);
        if (affinityConn) {
          let useAffinity = true;
          if (resolveProviderId(providerId) === "freepi") {
            const isMultiTurn = Array.isArray(body?.messages) && body.messages.some((m) => m?.role === "assistant");
            const hasExplicitSession = Boolean(body?.session_id || body?.conversation_id);
            const mustStaySticky = isMultiTurn || hasExplicitSession;
            if (!mustStaySticky) {
              try {
                const { getFreePiQueuePressure } = await import("open-sse/executors/freepi.js");
                const pressure = getFreePiQueuePressure(affinityConn.accessToken || affinityConn.apiKey || "");
                if (!pressure.idle) {
                  // Busy account on single turn: release sticky affinity so slot dispatcher can pick an idle account
                  clearAffinity(providerId, conversationKey);
                  useAffinity = false;
                }
              } catch (_) {}
            }
          } else if (availableConnections.length > 1 && getActiveConnLoad(affinityConn.id) > 0) {
            // Concurrent parallel burst with same conversationKey: spill over to idle accounts
            useAffinity = false;
          }

          if (useAffinity) {
            connection = affinityConn;
            log.info("CACHE_AFFINITY", `${provider} | warm KV-cache match → sticky on ${connection.id?.slice(0, 8)} (${connection.name || connection.email || "unnamed"})`);
            touchAffinity(providerId, conversationKey, connection.id);
            touchConnection(connection);
            if (resolveProviderId(providerId) === "freepi") {
              try {
                const { reserveFreePiSlot } = await import("open-sse/executors/freepi.js");
                reserveFreePiSlot(connection.accessToken || connection.apiKey || "");
              } catch (_) {}
            } else {
              claimConnSlot(connection.id);
            }
          }
        } else if (resolveProviderId(providerId) === "freepi") {
          const isMultiTurn = Array.isArray(body?.messages) && body.messages.some((m) => m?.role === "assistant");
          const hasExplicitSession = Boolean(body?.session_id || body?.conversation_id);
          const mustStaySticky = isMultiTurn || hasExplicitSession;
          const ownerConn = !excludeSet.has(affinityId) ? connections.find((c) => c.id === affinityId) : null;
          if (mustStaySticky && ownerConn && ownerConn.isActive !== false && isModelLockActive(ownerConn, model)) {
            const otherHealthy = availableConnections.some((c) => c.id !== affinityId);
            if (!otherHealthy) {
              const ownerLockUntil = getEarliestModelLockUntil(ownerConn) || new Date(Date.now() + 3000).toISOString();
              log.warn("FREEPI", `${provider} | owning account ${affinityId.slice(0, 8)} locked and no healthy sibling available`);
              return {
                allRateLimited: true,
                retryAfter: ownerLockUntil,
                retryAfterHuman: formatRetryAfter(ownerLockUntil),
                lastError: ownerConn.lastError || "FreePI owning account temporarily unavailable",
                lastErrorCode: ownerConn.errorCode || 503,
              };
            }
            log.warn("FREEPI", `${provider} | owning account ${affinityId.slice(0, 8)} locked — rotating conversation to a healthy sibling account`);
          }
          clearAffinity(providerId, conversationKey);
        } else {
          clearAffinity(providerId, conversationKey);
        }
      }
    }

    if (!connection && callerKey && isContinuation && resolveProviderId(providerId) === "freepi") {
      const prevId = servedForThread(callerKey, body);
      const prev = prevId ? availableConnections.find((c) => c.id === prevId && !isFreePiApiKeyConnection(c)) : null;
      if (prev) {
        connection = prev;
        log.info("AUTH", `${provider} | continuation with no pin → keeping ${connection.id?.slice(0, 8)} (history rewritten?)`);
        try {
          const { reserveFreePiSlot } = await import("open-sse/executors/freepi.js");
          reserveFreePiSlot(connection.accessToken || connection.apiKey || "");
        } catch (_) {}
        touchConnection(connection);
        if (conversationKey) {
          setAffinityConnection(providerId, conversationKey, connection.id);
          touchAffinity(providerId, conversationKey, connection.id);
        }
      }
    }

    if (connection) {
      // skip strategy
    } else if (resolveProviderId(providerId) === "freepi" && (strategy === "least-loaded" || strategy === "round-robin" || availableConnections.length > 0)) {
      if (strategy === "round-robin" && !FREE_PI_ROUND_ROBIN_WARNED.has(providerId)) {
        FREE_PI_ROUND_ROBIN_WARNED.add(providerId);
        log.warn?.("AUTH", `${provider} | round-robin is not usable with FreePI (conversations are pinned to one account) → using least-loaded`);
      }
      // Pick the FreePI account with fewest active in-flight streams so new
      // conversations spread evenly without client-side stream queuing.
      const { getFreePiQueuePressure, reserveFreePiSlot } = await import("open-sse/executors/freepi.js");
      const fpOrdered = interleaveOldAndNew(availableConnections);
      const fpN = fpOrdered.length;
      const fpStart = fpN > 0 ? ((RR_CURSOR_BY_PROVIDER.get(providerId) || 0) % fpN) : 0;
      let best = null;
      let bestIdx = fpStart;
      let bestLoad = Infinity;
      for (let offset = 0; offset < fpN; offset++) {
        const idx = (fpStart + offset) % fpN;
        const candidate = fpOrdered[idx];
        const pressure = isFreePiApiKeyConnection(candidate)
          ? { total: getActiveConnLoad(candidate.id) }
          : getFreePiQueuePressure(candidate.accessToken || candidate.apiKey || "");
        if (pressure.total < bestLoad) {
          best = candidate;
          bestIdx = idx;
          bestLoad = pressure.total;
          if (bestLoad === 0) break;
        }
      }
      if (fpN > 0) RR_CURSOR_BY_PROVIDER.set(providerId, (bestIdx + 1) % fpN);
      connection = best || fpOrdered[0];
      // Claim it immediately: two requests selecting in the same tick would
      // otherwise both see "idle" and pile onto one account.
      if (isFreePiApiKeyConnection(connection)) {
        claimConnSlot(connection.id);
      } else {
        reserveFreePiSlot(connection.accessToken || connection.apiKey || "");
      }
      if (bestLoad > 0) {
        log.info("AUTH", `${provider} | all accounts busy (shortest queue ${bestLoad}) → least-loaded ${connection.id?.slice(0, 8)}`);
      }
      touchConnection(connection);
    } else if (strategy === "round-robin" || strategy === "least-loaded") {
      const stickyLimit = Number(providerOverride.stickyRoundRobinLimit ?? settings.stickyRoundRobinLimit ?? 1);
      const stickyState = STICKY_USAGE_BY_PROVIDER.get(providerId);
      const stickyConn = stickyLimit > 1 && stickyState
        ? availableConnections.find((c) => c.id === stickyState.connId)
        : null;

      if (stickyConn && stickyState.count < stickyLimit && getActiveConnLoad(stickyConn.id) === 0) {
        connection = stickyConn;
        stickyState.count += 1;
        claimConnSlot(connection.id);
      } else {
        connection = pickParallelRoundRobin(providerId, availableConnections);
        if (connection && stickyLimit > 1) {
          STICKY_USAGE_BY_PROVIDER.set(providerId, { connId: connection.id, count: 1 });
        }
      }
      touchConnection(connection);
    } else {
      // fill-first: pick highest priority account, or spill over in parallel if active load > 0
      const primary = availableConnections[0];
      if (availableConnections.length > 1 && getActiveConnLoad(primary.id) > 0) {
        connection = pickParallelRoundRobin(providerId, availableConnections);
      } else {
        connection = primary;
        claimConnSlot(connection.id);
      }
      touchConnection(connection);
    }

    if (connection && callerKey && resolveProviderId(providerId) === "freepi" && !isFreePiApiKeyConnection(connection)) {
      rememberServed(callerKey, connection.id, body);
    }
    if (connection && conversationKey && allowAffinity) {
      setAffinityConnection(providerId, conversationKey, connection.id);
    }

    let connectionSpecificData = connection.providerSpecificData || {};

    // Provider-level proxy rotation or dead/quarantined-proxy bypass for standard providers
    const boundPoolId = connectionSpecificData?.proxyPoolId || providerOverride?.proxyPoolId || null;
    const boundUrlDead = Boolean(connectionSpecificData?.connectionProxyUrl && !connectionSpecificData.connectionProxyUrl.includes("127.0.0.1:40000") && isProxyUrlDead(connectionSpecificData.connectionProxyUrl));
    let cachedPools = null;
    let boundPoolInvalid = false;
    if (boundPoolId && !["__none__", "__all__", "warp-local-40000"].includes(boundPoolId)) {
      cachedPools = await getCachedActiveProxyPools();
      const boundPool = cachedPools.find((p) => p.id === boundPoolId);
      boundPoolInvalid = !boundPool || boundPool.testStatus === "error" || boundPool.testStatus === "degraded" || isProxyUrlDead(boundPool.proxyUrl);
    }
    const boundQuarantined = Boolean(boundPoolId && !["__none__", "__all__"].includes(boundPoolId) && (isProxyQuarantined(boundPoolId, providerId) || isProxyQuarantined(boundPoolId))) || boundPoolInvalid || boundUrlDead;
    if ((providerOverride.rotateStrategy && providerOverride.rotateStrategy !== "none") || boundQuarantined) {
      try {
        const allPools = cachedPools || (await getCachedActiveProxyPools());
        const preferredPoolIds = new Set(Array.isArray(providerOverride?.proxyPoolIds) ? providerOverride.proxyPoolIds : []);
        if (providerOverride?.proxyPoolId && !["__none__", "__all__", "resi-gw-20188"].includes(providerOverride.proxyPoolId)) {
          preferredPoolIds.add(providerOverride.proxyPoolId);
        }
        const isSharedRelay = (u = "") => /:(62000|42000)$/i.test(String(u).trim());
        const validPools = allPools
          .filter((p) => p.proxyUrl && p.testStatus !== "error" && p.testStatus !== "degraded" && !isProxyUrlDead(p.proxyUrl))
          .sort((a, b) => {
            const pa = preferredPoolIds.has(a.id) ? 0 : 1;
            const pb = preferredPoolIds.has(b.id) ? 0 : 1;
            if (pa !== pb) return pa - pb;
            const la = a.latencyMs || 9999;
            const lb = b.latencyMs || 9999;
            const fa = la < 3500 ? 0 : 1;
            const fb = lb < 3500 ? 0 : 1;
            if (fa !== fb) return fa - fb;
            return (isSharedRelay(a.proxyUrl) ? 1 : 0) - (isSharedRelay(b.proxyUrl) ? 1 : 0) || la - lb;
          });
        const eligiblePools = validPools.filter((p) => !isProxyQuarantined(p.id, providerId) && !isProxyQuarantined(p.id));
        const activeList = eligiblePools.length > 0 ? eligiblePools : validPools;

        if (activeList.length > 0) {
          const fastPools = activeList.filter((p) => (p.latencyMs || 9999) <= 2500);
          const candidatePools = (fastPools.length >= 3 ? fastPools : activeList).slice(0, 20);
          const poolIds = candidatePools.map((p) => p.id);
          const rotMode = (providerOverride.rotateStrategy && providerOverride.rotateStrategy !== "none") ? providerOverride.rotateStrategy : "round-robin";
          const pickedPoolId = pickProxyPoolId(poolIds, rotMode, providerId) || poolIds[0];
          if (pickedPoolId) {
            connectionSpecificData = {
              ...connectionSpecificData,
              proxyPoolId: pickedPoolId,
            };
          }
        }
      } catch (err) {
        log.warn("AUTH", `${provider} | proxy rotation resolution failed: ${err.message}`);
      }
    }

    const resolvedProxy = await resolveConnectionProxyConfig(connectionSpecificData);

    return {
      authType: connection.authType,
      apiKey: connection.apiKey,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      idToken: connection.idToken,
      expiresAt: connection.expiresAt,
      expiresIn: connection.expiresIn,
      lastRefreshAt: connection.lastRefreshAt,
      projectId: connection.projectId,
      connectionName: connection.displayName || connection.name || connection.email || connection.id,
      copilotToken: connection.providerSpecificData?.copilotToken,
      providerSpecificData: {
        ...(connection.providerSpecificData || {}),
        connectionProxyEnabled: resolvedProxy.connectionProxyEnabled,
        connectionProxyUrl: resolvedProxy.connectionProxyUrl,
        connectionNoProxy: resolvedProxy.connectionNoProxy,
        connectionProxyPoolId: resolvedProxy.proxyPoolId || null,
        vercelRelayUrl: resolvedProxy.vercelRelayUrl || "",
        strictProxy: resolvedProxy.strictProxy === true || (providerId === "kilo-free" && Boolean(resolvedProxy.connectionProxyUrl)),
      },
      connectionId: connection.id,
      // Include current status for optimization check
      testStatus: connection.testStatus,
      lastError: connection.lastError,
      // Pass full connection for clearAccountError to read modelLock_* keys
      availableAccountCount: availableConnections.length,
      _activeConnectionCount: connections.length,
      _connection: connection
    };
  } finally {
    if (resolveMutex) resolveMutex();
  }
}

/**
 * Mark account+model as unavailable — locks modelLock_${model} in DB.
 * All errors (429, 401, 5xx, etc.) lock per model, not per account.
 * @param {string} connectionId
 * @param {number} status - HTTP status code from upstream
 * @param {string} errorText
 * @param {string|null} provider
 * @param {string|null} model - The specific model that triggered the error
 * @returns {{ shouldFallback: boolean, cooldownMs: number }}
 */
export async function markAccountUnavailable(connectionId, status, errorText, provider = null, model = null, resetsAtMs = null) {
  if (!connectionId) return { shouldFallback: false, cooldownMs: 0 };
  if (connectionId.startsWith("noauth-resi-gw")) {
    return { shouldFallback: true, cooldownMs: 0 };
  }
  if (connectionId.startsWith("noauth-proxy")) {
    const parts = connectionId.split(":");
    const poolId = parts[1];
    const msg = errorText || "";
    const isNetworkProxyError =
      status === 407 ||
      status === 502 ||
      status === 504 ||
      status === 524 ||
      msg.includes("timeout") ||
      msg.includes("timed out") ||
      msg.includes("524") ||
      msg.includes("ProxyConnect") ||
      msg.includes("tunnel error") ||
      msg.includes("ECONNRESET") ||
      msg.includes("ECONNREFUSED");
    const isPayloadTooLarge = status === 413 && (msg.includes("too_long") || msg.includes("Text too long") || msg.includes("Role text too long"));
    if (isPayloadTooLarge) {
      return { shouldFallback: false, cooldownMs: 0 };
    }
    const isProviderScopedError =
      status === 403 ||
      status === 429 ||
      status === 413 ||
      msg.includes("Abuse") ||
      msg.includes("FreeTierError") ||
      msg.includes("FreeUsageLimitError") ||
      msg.includes("Rate limit exceeded");
    if (poolId) {
      if (isNetworkProxyError) {
        quarantineProxy(poolId, 3 * 60 * 1000);
      } else if (isProviderScopedError) {
        const isGptMeDailyLimit = provider === "gptme" && (msg.includes("allowance") || msg.includes("daily") || msg.includes("limit"));
        const isOpenCodeDailyLimit = provider === "opencode" && msg.includes("FreeUsageLimitError");
        const isFastWindowProvider = provider === "ovh" || provider === "venice" || (provider === "opencode" && !isOpenCodeDailyLimit) || provider === "kilo-free" || (provider === "gptme" && !isGptMeDailyLimit);
        const ttlMs = isGptMeDailyLimit ? 30 * 60 * 1000 : (isOpenCodeDailyLimit ? 10 * 60 * 1000 : (isFastWindowProvider ? 15 * 1000 : 60 * 1000));
        quarantineProxy(poolId, ttlMs, provider || null);
      }
    }
    // A proxy failure on a free no-auth provider should rotate IMMEDIATELY (0ms) to another proxy in pool!
    return { shouldFallback: true, cooldownMs: 0 };
  }
  if (connectionId === "noauth" || connectionId === "noauth-direct" || connectionId === "agy-cli") {
    // If direct VPS IP encounters a temporary 403, 429, 524, 502, 504, try next fallback connection if available
    if (status === 403 || status === 429 || status === 524 || status === 502 || status === 504) {
      return { shouldFallback: true, cooldownMs: 15000 };
    }
    return { shouldFallback: false, cooldownMs: 0 };
  }
  const conn = await getProviderConnectionById(connectionId);
  const backoffLevel = conn?.backoffLevel || 0;

  // GitHub premium-request exhaustion is account-wide until the next UTC month.
  const githubResetAtMs = githubMonthlyResetMs(status, errorText, provider);

  // Provider-specific precise cooldown (e.g. codex usage_limit_reached resets_at) overrides backoff
  let shouldFallback, cooldownMs, shouldLock, newBackoffLevel, retryOther;
  if (githubResetAtMs) {
    shouldFallback = true;
    cooldownMs = githubResetAtMs - Date.now();
    newBackoffLevel = 0;
  } else if (resetsAtMs && resetsAtMs > Date.now()) {
    shouldFallback = true;
    // Antigravity quota API provides exact per-model resetAt. Do not truncate it.
    cooldownMs = resolveProviderId(provider) === "antigravity"
      ? resetsAtMs - Date.now()
      : Math.min(resetsAtMs - Date.now(), MAX_RATE_LIMIT_COOLDOWN_MS);
    newBackoffLevel = 0;
  } else {
    ({ shouldFallback, cooldownMs, shouldLock, newBackoffLevel, retryOther } = checkFallbackError(status, errorText, backoffLevel, resolveProviderId(provider)));
  }
  // A rejected request is the caller's mistake, so no account gets cooled down.
  // `retryOther` is the exception: the account is healthy but holds no claim on this
  // conversation (FreePI pins a thread to one account), so the caller moves on.
  if (shouldLock === false) {
    if (retryOther) return { shouldFallback: true, cooldownMs: 0, retryOther: true };
    return { shouldFallback: false, cooldownMs: 0 };
  }
  if (!shouldFallback) return { shouldFallback: false, cooldownMs: 0 };

  const reason = typeof errorText === "string" ? errorText.slice(0, 200) : "Provider error";
  const freePiCreditError = resolveProviderId(provider) === "freepi" && isFreePiCreditOrCapError(status, errorText);
  const isAccountWideBilling = status === 402 && !(freePiCreditError && model);
  const lockUpdate = buildModelLockUpdate(githubResetAtMs || isAccountWideBilling ? null : model, cooldownMs);
  const connName = conn?.displayName || conn?.name || conn?.email || connectionId.slice(0, 8);
  const settings = await getSettings();

  // If an account is permanently dead (401 invalid key, 403 forbidden/banned, 402 out of credits/insufficient balance),
  // auto-delete it immediately when autoDeleteDeadKeys is enabled.
  const isDeadAuth = status === 401 || (status === 403 && resolveProviderId(provider) !== "freepi");
  const isOutOfCredits = !freePiCreditError && (status === 402 || (typeof errorText === "string" && (
    errorText.toLowerCase().includes("insufficient_quota") ||
    errorText.toLowerCase().includes("quota exceeded") ||
    errorText.toLowerCase().includes("out of credits") ||
    errorText.toLowerCase().includes("balance is insufficient") ||
    errorText.toLowerCase().includes("token quota exhausted") ||
    errorText.toLowerCase().includes("invalid_api_key")
  )));

  if ((settings.autoDeleteDeadKeys === true || settings.autoPruneDeadConnections === true) && resolveProviderId(provider) !== "openai-compatible-chat-9740f686-c63d-4c73-9802-d7653278f09c") {
    if (isDeadAuth || isOutOfCredits) {
      try {
        const { deleteProviderConnection } = await import("@/lib/localDb");
        await deleteProviderConnection(connectionId);
        log.warn("AUTH", `🗑 Auto-deleted dead/exhausted connection ${connName} [${status}]`);
        return { shouldFallback: true, cooldownMs: 0 };
      } catch (e) {
        log.error("AUTH", `Failed to auto-delete dead connection ${connectionId}:`, e.message);
      }
    }
  }

  // Determine if this error is strictly scoped to a specific model or affects the whole account.
  // Model-scoped errors include:
  // - Any rate limit (429) or model quota/capacity failure when a model is specified
  // - Any plan restriction (400, 404, 406, "model is not supported", "model_not_found") when a model is specified
  // Account-wide failures include:
  // - 401 / 403 (dead or revoked authentication)
  // - 402 / out of credits (insufficient balance across the whole account)
  // - Global rate limits without a model or with githubResetAtMs (account-level lock)
  if (typeof connectionId === "string" && connectionId.startsWith("noauth-")) {
    // Rotating proxy passes (resi-gw & pools) get fresh IPs on retry, so never lock them globally or write DB
    if (connectionId.startsWith("noauth-resi-gw:") || connectionId.startsWith("noauth-proxy:")) {
      return { shouldFallback: true, cooldownMs: 0 };
    }
    const directCd = Math.min(Math.max(cooldownMs || 45000, 15000), 120000);
    const resolvedProv = resolveProviderId(provider);
    cooldownRegistry.mark(model ? `noauth-direct|${resolvedProv}|${model}` : `noauth-direct|${resolvedProv}`, directCd, reason);
    log.info("COOLDOWN", `⏳ Public (Direct) [${provider}/${model || "all"}] cooled ${Math.round(directCd / 1000)}s → rotating to proxy`);
    return { shouldFallback: true, cooldownMs: directCd };
  }

  const isModelScoped = Boolean(model) && !githubResetAtMs && !isDeadAuth && !isOutOfCredits;

  // Trip circuit breaker on actual connection/server-level errors (not per-model rate limits or model restrictions)
  if (shouldFallback && connectionId && connectionId !== "noauth") {
    const cdDuration = cooldownMs || (githubResetAtMs ? Math.max(1000, githubResetAtMs - Date.now()) : 30000);
    if (isModelScoped) {
      // Cooldown ONLY this model on this connection; do NOT trip circuit breaker on the whole account
      cooldownRegistry.mark(`${connectionId}|${model}`, cdDuration, reason);
      log.info("COOLDOWN", `⏳ Connection ${connName} model [${model}] placed in cooldown for ${Math.round(cdDuration / 1000)}s`);
    } else {
      // Trip circuit breaker on actual account/connection-level errors
      cooldownRegistry.mark(connectionId, cdDuration, reason);
      tripCircuitBreaker(connectionId, { status, error: reason, provider, model });
      log.info("COOLDOWN", `⏳ Connection ${connName} [${provider}] placed in account cooldown for ${Math.round(cdDuration / 1000)}s`);
    }
  }

  const updatePayload = {
    ...lockUpdate,
    lastError: reason,
    errorCode: status,
    lastErrorAt: new Date().toISOString(),
    backoffLevel: newBackoffLevel ?? backoffLevel
  };

  // Only mark the entire connection testStatus as "unavailable" if it is an account-level failure.
  // If only a specific model is locked, keep the account testStatus intact (e.g. "active") so other models remain usable.
  if (!isModelScoped) {
    updatePayload.testStatus = "unavailable";
  }

  await updateProviderConnection(connectionId, updatePayload);

  const lockKey = Object.keys(lockUpdate)[0];
  log.warn("AUTH", `${connName} locked ${lockKey} for ${Math.round(cooldownMs / 1000)}s [${status}]`);

  if (provider && status && reason) {
    console.error(`❌ ${provider} [${status}]: ${reason}`);
  }

  return { shouldFallback: true, cooldownMs };
}

/**
 * Clear account error status on successful request.
 * - Clears modelLock_${model} (the model that just succeeded)
 * - Lazy-cleans any other expired modelLock_* keys
 * - Resets error state only if no active locks remain
 * @param {string} connectionId
 * @param {object} currentConnection - credentials object (has _connection) or raw connection
 * @param {string|null} model - model that succeeded
 */
export async function clearAccountError(connectionId, currentConnection, model = null) {
  if (!connectionId || connectionId === "noauth") return;
  if (typeof connectionId === "string" && connectionId.startsWith("noauth-")) {
    if (connectionId === "noauth-direct") {
      cooldownRegistry.clear("noauth-direct");
      if (model) cooldownRegistry.clear(`noauth-direct|${model}`);
    }
    return;
  }
  recordCircuitSuccess(connectionId);
  const conn = currentConnection._connection || currentConnection;
  const now = Date.now();
  const allLockKeys = Object.keys(conn).filter(k => k.startsWith("modelLock_"));

  if (!conn.testStatus && !conn.lastError && allLockKeys.length === 0) return;

  // Keys to clear: current model's lock + all expired locks
  const keysToClear = allLockKeys.filter(k => {
    if (model && k === `modelLock_${model}`) return true; // succeeded model
    if (model && k === "modelLock___all") return true;    // account-level lock
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() <= now;   // expired
  });

  if (keysToClear.length === 0 && conn.testStatus !== "unavailable" && !conn.lastError) return;

  // Check if any active locks remain after clearing
  const remainingActiveLocks = allLockKeys.filter(k => {
    if (keysToClear.includes(k)) return false;
    const expiry = conn[k];
    return expiry && new Date(expiry).getTime() > now;
  });

  const clearObj = Object.fromEntries(keysToClear.map(k => [k, null]));

  // Only reset error state if no active locks remain
  if (remainingActiveLocks.length === 0) {
    Object.assign(clearObj, {
      testStatus: "active",
      lastError: null,
      errorCode: null,
      lastErrorAt: null,
      backoffLevel: 0
    });
  }

  await updateProviderConnection(connectionId, clearObj);
}

const RATE_LIMIT_STATUS = 429;

function getWindowRemainingPercent(window) {
  if (!window || typeof window !== "object" || window.unlimited) return null;
  if (typeof window.remainingPercentage === "number") return window.remainingPercentage;
  const total = Number(window.total);
  const used = Number(window.used);
  if (total > 0 && Number.isFinite(used)) return ((total - used) / total) * 100;
  return null;
}

function hasQuotaCapacity(quotas) {
  const measured = Object.values(quotas || {}).map(getWindowRemainingPercent).filter((v) => v !== null);
  return measured.length > 0 && measured.every((v) => v > 0);
}

function isLockReleasedByUsage(provider, usage, lockKey) {
  if (provider === "codex") return usage.limitReached === false;
  if (provider === "claude") {
    const model = lockKey === MODEL_LOCK_ALL ? null : lockKey.slice(MODEL_LOCK_PREFIX.length);
    return isClaudeUsageAvailable(usage, model);
  }
  return hasQuotaCapacity(usage.quotas);
}

export async function releaseRateLimitFromUsage(connectionId, usage, readStartedAt) {
  if (!usage?.quotas || usage.message) return false;
  const conn = await getProviderConnectionById(connectionId);
  if (!conn || Number(conn.errorCode) !== RATE_LIMIT_STATUS) return false;
  if (new Date(conn.lastErrorAt).getTime() > readStartedAt) return false;

  const now = Date.now();
  const lockKeys = Object.keys(conn).filter((k) => k.startsWith(MODEL_LOCK_PREFIX) && conn[k]);
  const activeLocks = lockKeys.filter((k) => new Date(conn[k]).getTime() > now);
  let released;
  if (activeLocks.length) {
    released = activeLocks.filter((k) => isLockReleasedByUsage(conn.provider, usage, k));
    if (released.length === 0) return false;
  } else {
    if (!isLockReleasedByUsage(conn.provider, usage, MODEL_LOCK_ALL)) return false;
    released = [];
  }

  const update = Object.fromEntries(lockKeys
    .filter((k) => released.includes(k) || !activeLocks.includes(k))
    .map((k) => [k, null]));
  if (released.length === activeLocks.length) {
    Object.assign(update, { testStatus: "active", lastError: null, errorCode: null, lastErrorAt: null, backoffLevel: 0 });
  }
  await updateProviderConnection(conn.id, update);
  log.info("AUTH", `${conn.provider} | usage shows quota available, released ${released.length || "stale"} 429 lock(s) for ${conn.id?.slice(0, 8)}`);
  return true;
}

const INTERNAL_PROBE_KEY = "__aries-internal-probe__";
const CLI_TOKEN_HEADER = "x-aries-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";

/**
 * Extract API key from request headers
 */
export function extractApiKey(request) {
  const cliToken = request.headers.get(CLI_TOKEN_HEADER);
  if (cliToken && cliToken === getConsistentMachineIdSync(CLI_TOKEN_SALT)) {
    return INTERNAL_PROBE_KEY;
  }
  // Check Authorization header first
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  // Check Anthropic x-api-key header
  const xApiKey = request.headers.get("x-api-key");
  if (xApiKey) {
    return xApiKey;
  }

  return null;
}

/**
 * Validate API key (optional - for local use can skip)
 */
export async function isValidApiKey(apiKey, requestedModel = null, clientIp = null) {
  if (apiKey === INTERNAL_PROBE_KEY) return true;
  if (!apiKey) return false;
  return await validateApiKey(apiKey, requestedModel, clientIp);
}

