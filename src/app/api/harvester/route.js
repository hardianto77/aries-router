import { NextResponse } from "next/server";
import {
  state,
  executeHarvestCycle,
  executePruneCycle,
  distributeHarvestedFairlyToProviders,
  getHarvesterState,
  syncHarvestedToResidentialFiles,
  probePoolTarget,
  probeAllPools,
  HARVEST_FEEDS,
} from "@/lib/network/harvestCore.js";
import { getProxyPools, getProviderConnections, updateProviderConnection } from "@/models";

export const dynamic = "force-dynamic";

async function buildStatus() {
  const { timer: _t, ...st } = getHarvesterState();
  st.builtInFeedsCount = HARVEST_FEEDS.length;
  try {
    const pools = await getProxyPools();
    const managed = pools.filter((p) => p.harvestedBy === "proxy-harvest" || String(p.name || "").startsWith("9r-"));
    st.harvestedPools = managed.slice(0, 50).map((p) => ({
      id: p.id,
      name: p.name,
      proxyUrl: p.proxyUrl,
      type: p.type || "http",
      isActive: p.isActive,
      testStatus: p.testStatus,
      lastError: p.lastError || null,
      latencyMs: p.latencyMs || null,
      egressIp: p.egressIp || null,
      loc: p.loc || null,
    }));
    st.totalPoolsCount = pools.length;
    st.managedPoolsCount = managed.length;
    st.publicCount = pools.filter((p) => p.isActive !== false && (p.testStatus === "active" || p.testStatus === "working")).length;
    st.activeCount = st.publicCount;
    st.degradedCount = pools.filter((p) => p.testStatus === "degraded").length;
    st.erroredCount = pools.filter((p) => p.testStatus === "error").length;
    st.credentialedCount = 0;
    st.lastDatacenterBlocked = st.lastDatacenterBlocked ?? 0;
    st.cooldownCount = st.cooldownCount ?? 0;
    st.avgLatencyMs = st.avgLatencyMs ?? null;
  } catch {}
  return st;
}

export async function GET() {
  return NextResponse.json(await buildStatus());
}

export async function POST(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const { action } = body;

    if (action === "stop") {
      state.running = false;
      state._inCycle = false;
      state.loopIntervalMinutes = 0;
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
      state.lastMessage = "Harvester stopped by user.";
      return NextResponse.json({ success: true, running: false, message: state.lastMessage });
    }

    if (action === "probe") {
      const r = await probePoolTarget({
        poolId: body.poolId,
        proxyUrl: body.proxyUrl,
        saveIfValid: body.saveIfValid === true,
      });
      return NextResponse.json(r);
    }

    if (action === "probe-all") {
      const r = await probeAllPools();
      return NextResponse.json({ success: true, ...r });
    }

    if (action === "prune") {
      const stats = await executePruneCycle();
      return NextResponse.json({ success: true, message: state.lastMessage, ...stats });
    }

    if (action === "distribute") {
      const distStats = await distributeHarvestedFairlyToProviders({
        getProxyPools,
        getProviderConnections,
        updateProviderConnection,
      });
      const message = `Fairly distributed ${distStats.distinctProxiesUsed} live proxies across ${distStats.providersCovered} providers (${distStats.totalExternalConnections} connections, 0 group pools).`;
      state.lastMessage = message;
      return NextResponse.json({ success: true, stats: distStats, message });
    }

    if (action === "sync") {
      const pools = await getProxyPools();
      syncHarvestedToResidentialFiles(pools);
      const distStats = await distributeHarvestedFairlyToProviders({
        getProxyPools,
        getProviderConnections,
        updateProviderConnection,
      });
      const message = `Synced proxy poll: ${distStats.distinctProxiesUsed} live proxies distributed across ${distStats.providersCovered} providers (${distStats.totalExternalConnections} connections, 0 group pools).`;
      state.lastMessage = message;
      return NextResponse.json({ success: true, stats: distStats, message });
    }

    const target = body.target;
    const maxCandidates = body.maxCandidates;
    const loopMinutes = body.loopMinutes ?? body.loopIntervalMinutes ?? 0;
    const customFeeds = body.customFeeds || [];

    const numericTarget = Math.max(1, Math.min(Number(target) || 5, 500));
    const numericMaxScan = Math.max(50, Math.min(Number(maxCandidates) || 1000, 50000));
    const numericLoop = Number(loopMinutes) >= 0 ? Number(loopMinutes) : 0;
    const cleanFeeds = Array.isArray(customFeeds)
      ? customFeeds.map((f) => String(f).trim()).filter((f) => f.startsWith("http"))
      : state.customFeeds || [];

    state.targetCount = numericTarget;
    state.maxCandidates = numericMaxScan;
    state.customFeeds = cleanFeeds;
    state.loopIntervalMinutes = numericLoop;
    state.running = true;

    scheduleNextLoop();
    executeHarvestCycle(numericTarget, numericMaxScan, cleanFeeds);

    return NextResponse.json({
      success: true,
      running: true,
      targetCount: numericTarget,
      maxCandidates: numericMaxScan,
      customFeedsCount: cleanFeeds.length,
      loopIntervalMinutes: numericLoop,
      message: `Harvester started: Target ${numericTarget} proxies (scanning up to ${numericMaxScan} candidates)${numericLoop > 0 ? `, looping every ${numericLoop}m` : ""}. Running in background.`,
    });
  } catch (error) {
    console.error("Proxy harvest error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to control proxy harvester" },
      { status: 500 }
    );
  }
}

function scheduleNextLoop() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.running && state.loopIntervalMinutes > 0) {
    state.timer = setInterval(() => {
      if (state.running) executeHarvestCycle(state.targetCount, state.maxCandidates, state.customFeeds);
    }, state.loopIntervalMinutes * 60 * 1000);
  }
}
