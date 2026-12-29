import {
  getProxyPools,
  getProviderConnections,
  getProviderNodes,
  bulkUpdateConnectionProxies,
  updateProviderConnection,
  updateProxyPool,
  deleteProxyPools,
  createProxyPool,
} from "@/models";
import { getSettings, updateSettings } from "@/lib/localDb";
import { AI_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, ALIAS_TO_ID } from "@/shared/constants/providers";
import {
  distributeHarvestedFairlyToProviders,
  bindLiveWarpToProviders,
  syncHarvestedToResidentialFiles,
} from "@/lib/network/harvestCore.js";

const KNOWN_PROVIDER_IDS = Object.keys(AI_PROVIDERS || {});
const NO_AUTH_PROVIDER_IDS = Array.from(
  new Set([
    "opencode",
    "ovh",
    "venice",
    "gptme",
    "kilo-free",
    ...Object.keys(AI_PROVIDERS || {}).filter((id) => Boolean(AI_PROVIDERS[id]?.noAuth)),
    ...Object.keys(FREE_PROVIDERS || {}).filter((id) => Boolean(FREE_PROVIDERS[id]?.noAuth)),
    ...Object.keys(FREE_TIER_PROVIDERS || {}).filter((id) => Boolean(FREE_TIER_PROVIDERS[id]?.noAuth)),
  ])
);

export async function syncAllProvidersWithLivePools({
  targetProvider = null,
  verifyLive = true,
  strictNoProxyFlag = null,
  allowWarpFallback = false,
} = {}) {
  const stats = await distributeHarvestedFairlyToProviders({
    getProxyPools,
    getProviderConnections,
    getProviderNodes,
    bulkUpdateConnectionProxies,
    updateProviderConnection,
    updateProxyPool,
    deleteProxyPools,
    createProxyPool,
    getSettings,
    updateSettings,
    knownProviders: KNOWN_PROVIDER_IDS,
    noAuthProviders: NO_AUTH_PROVIDER_IDS,
    aliasToId: ALIAS_TO_ID,
    targetProvider,
    verifyLive,
    strictNoProxyFlag,
    allowWarpFallback,
  });

  if (verifyLive) {
    const pools = await getProxyPools().catch(() => []);
    syncHarvestedToResidentialFiles(pools, { strictNoProxyFlag });
  }
  return stats;
}

export async function syncAllProvidersWithLiveWarp({ targetProvider = null, timeoutMs = 6000 } = {}) {
  return bindLiveWarpToProviders({
    getProxyPools,
    getProviderConnections,
    getProviderNodes,
    bulkUpdateConnectionProxies,
    updateProviderConnection,
    updateProxyPool,
    createProxyPool,
    getSettings,
    updateSettings,
    knownProviders: KNOWN_PROVIDER_IDS,
    noAuthProviders: NO_AUTH_PROVIDER_IDS,
    aliasToId: ALIAS_TO_ID,
    targetProvider,
    timeoutMs,
  });
}

export function formatDistributionSummary(stats, { prefix = "Bound", targetProvider = null } = {}) {
  if (!stats) return "Provider proxy synchronization finished.";
  const targetLabel = targetProvider
    ? `${stats.updatedConnections} ${targetProvider} connection(s)`
    : `${stats.providersCovered} providers (${stats.updatedConnections} connections, ${stats.providerStrategiesUpdated || 0} provider strategies)`;

  if (stats.distinctProxiesUsed > 0) {
    const warpNote = stats.warpBindings > 0
      ? ` + WARP overflow (${stats.warpBindings} conns${stats.warpEgressIp ? `, ${stats.warpEgressIp}` : ""})`
      : "";
    return `${prefix} ${stats.distinctProxiesUsed} live residential proxies across ${targetLabel}${warpNote}.`;
  }

  if (stats.warpLive && stats.warpBindings > 0) {
    const ipTag = stats.warpEgressIp ? ` (${stats.warpEgressIp}${stats.warpLoc ? ` · ${stats.warpLoc}` : ""})` : "";
    return `${prefix} live WARP${ipTag} across ${targetLabel}.`;
  }

  return "No live verified residential proxies available to bind.";
}
