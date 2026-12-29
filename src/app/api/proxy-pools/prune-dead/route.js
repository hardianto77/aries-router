import { NextResponse } from "next/server";
import { getProxyPools, deleteProxyPools, getProviderConnections } from "@/models";
import { syncHarvestedToResidentialFiles } from "@/lib/network/harvestCore.js";
import { syncAllProvidersWithLivePools } from "@/lib/network/providerProxySync.js";
import { fetch as undiciFetch } from "undici";

export const dynamic = "force-dynamic";
const PINNED_POOL_IDS = new Set(["warp-local-40000"]);
const DEAD_STATUSES = new Set(["error", "dead", "failed", "retired", "datacenter_blocked", "proxy_flagged"]);

/**
 * DELETE /api/proxy-pools/prune-dead
 * Deletes all dead/inactive proxy pools not used by active connections, then re-syncs live pools.
 */
export async function DELETE() {
  try {
    const [pools, connections] = await Promise.all([
      getProxyPools(),
      getProviderConnections(),
    ]);

    const boundIds = new Set(
      connections
        .filter((c) => c?.isActive !== false && c?.isActive !== 0)
        .map((c) => c?.providerSpecificData?.proxyPoolId || c?.proxyPoolId || c?.connectionProxyPoolId)
        .filter(Boolean)
    );

    const deadPools = pools.filter(
      (p) =>
        !PINNED_POOL_IDS.has(p.id) &&
        !boundIds.has(p.id) &&
        (p.isActive === false || DEAD_STATUSES.has(p.testStatus) || Boolean(p.lastError))
    );

    if (deadPools.length === 0) {
      return NextResponse.json({
        success: true,
        message: "No dead proxies to prune",
        deletedCount: 0,
      });
    }

    const deadIds = deadPools.map((p) => p.id);
    const removed = await deleteProxyPools(deadIds);
    const remaining = await getProxyPools().catch(() => []);
    syncHarvestedToResidentialFiles(remaining);
    await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
    await syncAllProvidersWithLivePools({ verifyLive: true }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: `Pruned ${removed.length} dead proxy pool(s)`,
      deletedCount: removed.length,
    });
  } catch (error) {
    console.error("Error pruning dead proxies:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to prune dead proxies" },
      { status: 500 }
    );
  }
}
