import { NextResponse } from "next/server";
import {
  state,
  executeHarvestCycle,
  executePruneCycle,
  getHarvesterState,
  syncHarvestedToResidentialFiles,
  probePoolTarget,
  probeAllPools,
  scheduleNextLoop,
  resumeHarvesterScheduler,
  saveHarvesterConfig,
  isHarvestManagedPool,
  computeSevenDayLifecycle,
  classifySourceKind,
  HARVEST_FEEDS,
} from "@/lib/network/harvestCore.js";
import { syncAllProvidersWithLivePools, formatDistributionSummary } from "@/lib/network/providerProxySync.js";
import { maskProxyUrl } from "@/lib/network/residentialProxyEngine.js";
import { getProxyPools, getProviderConnections, getProviderNodes, bulkUpdateConnectionProxies, updateProviderConnection, updateProxyPool } from "@/models";

export const dynamic = "force-dynamic";
try { resumeHarvesterScheduler(); } catch {}

function formatHarvestPoolItem(p, nowMs = Date.now()) {
  const lc = computeSevenDayLifecycle(p, nowMs);
  return {
    id: p.id,
    name: p.name,
    proxyUrl: maskProxyUrl(p.proxyUrl),
    type: p.type || "http",
    isActive: p.isActive !== false,
    testStatus: p.testStatus || (p.isActive === false ? "error" : "active"),
    lastError: p.lastError || null,
    egressIp: p.egressIp || null,
    ingressIp: p.ingressIp || null,
    countryCode: p.countryCode || p.loc || null,
    country: p.country || null,
    city: p.city || null,
    isp: p.isp || null,
    asn: p.asn || null,
    networkClass: p.networkClass || (p.isResidential ? "residential" : "unverified"),
    ipType: p.ipType || (p.isResidential ? "residential" : "unverified"),
    isResidential: p.isResidential === true,
    proxyFlagged: Boolean(p.proxyFlagged),
    latencyMs: p.latencyMs || null,
    jitterMs: p.jitterMs ?? null,
    stabilityPct: p.stabilityPct ?? (p.isActive !== false ? 100 : 0),
    consecutiveOk: Number.isFinite(Number(p.consecutiveOk)) ? Number(p.consecutiveOk) : 1,
    consecutiveFailures: Number.isFinite(Number(p.consecutiveFailures)) ? Number(p.consecutiveFailures) : 0,
    totalFailures: Number.isFinite(Number(p.totalFailures)) ? Number(p.totalFailures) : 0,
    sourceKind: p.sourceKind || classifySourceKind(p.proxyUrl),
    firstVerifiedAt: lc.firstVerifiedAt,
    expiresAt: lc.expiresAt,
    ageHours: lc.ageHours,
    remainingDays: lc.remainingDays,
    lastTestedAt: p.lastTestedAt || null,
    loc: p.loc || p.countryCode || null,
  };
}

async function buildStatus() {
  const { timer: _t, ...st } = getHarvesterState();
  st.builtInFeedsCount = HARVEST_FEEDS.length;
  try {
    const pools = await getProxyPools();
    const nowMs = Date.now();
    const managed = pools.filter((p) => isHarvestManagedPool(p)).sort((a, b) =>
      ((a.isActive !== false && (a.testStatus === "active" || a.testStatus === "working")) ? 0 : 1) -
      ((b.isActive !== false && (b.testStatus === "active" || b.testStatus === "working")) ? 0 : 1) ||
      ((Number(a.consecutiveFailures) || 0) - (Number(b.consecutiveFailures) || 0)) ||
      ((a.isResidential === true ? 0 : 1) - (b.isResidential === true ? 0 : 1)) ||
      ((a.latencyMs || 9999) - (b.latencyMs || 9999))
    );
    st.harvestedPools = managed.filter((p) => p.isActive !== false && p.testStatus !== "error").slice(0, 500).map((p) => formatHarvestPoolItem(p, nowMs));
    st.totalPoolsCount = pools.length;
    st.managedPoolsCount = managed.length;
    st.publicCount = pools.filter((p) => p.isActive !== false && (p.testStatus === "active" || p.testStatus === "working")).length;
    st.activeCount = managed.filter((p) => p.isActive !== false && (p.testStatus === "active" || p.testStatus === "working")).length;
    st.degradedCount = pools.filter((p) => p.testStatus === "degraded").length;
    st.erroredCount = pools.filter((p) => p.isActive === false || p.testStatus === "error" || p.testStatus === "dead").length;
    st.credentialedCount = managed.filter((p) => classifySourceKind(p.proxyUrl) === "credentialed").length;
    st.lastDatacenterBlocked = st.lastDatacenterBlocked ?? 0;
    st.cooldownCount = st.cooldownCount ?? 0;

    const lats = managed
      .filter((p) => p.isActive !== false && Number.isFinite(Number(p.latencyMs)) && Number(p.latencyMs) > 0)
      .map((p) => Number(p.latencyMs));
    if (lats.length > 0) {
      st.avgLatencyMs = Math.round(lats.reduce((a, b) => a + b, 0) / lats.length);
    }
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
    const hasExplicitStrict = typeof body.strictNoProxyFlag === "boolean";
    const strictNoProxyFlag = hasExplicitStrict
      ? body.strictNoProxyFlag
      : state.strictNoProxyFlag !== false;
    if (hasExplicitStrict) {
      state.strictNoProxyFlag = strictNoProxyFlag;
      saveHarvesterConfig({ strictNoProxyFlag });
    }

    if (action === "set-config" || action === "config") {
      state.strictNoProxyFlag = strictNoProxyFlag;
      saveHarvesterConfig({ strictNoProxyFlag });
      try {
        const pools = await getProxyPools();
        syncHarvestedToResidentialFiles(pools, { strictNoProxyFlag });
        await fetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
      } catch {}
      const msg = strictNoProxyFlag
        ? "Anti-429 enabled: Datacenter & Proxy-Flagged IPs blocked (Pure Residential only)."
        : "Anti-429 disabled: Datacenter & Proxy-Flagged IPs allowed into pools.";
      state.lastMessage = msg;
      return NextResponse.json({ success: true, strictNoProxyFlag, message: msg });
    }

    if (action === "stop") {
      state.running = false;
      state._inCycle = false;
      state.loopIntervalMinutes = 0;
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
      saveHarvesterConfig({ running: false, loopIntervalMinutes: 0 });
      state.lastMessage = "Harvester stopped by user.";
      return NextResponse.json({ success: true, running: false, message: state.lastMessage });
    }

    if (action === "probe") {
      const r = await probePoolTarget({
        poolId: body.poolId,
        proxyUrl: body.proxyUrl,
        saveIfValid: body.saveIfValid === true,
        strictNoProxyFlag,
      });
      return NextResponse.json(r);
    }

    if (action === "probe-all") {
      const r = await probeAllPools(strictNoProxyFlag);
      return NextResponse.json({ success: true, ...r });
    }

    if (action === "prune") {
      const stats = await executePruneCycle(strictNoProxyFlag);
      return NextResponse.json({ success: true, message: state.lastMessage, ...stats });
    }

    if (action === "distribute") {
      const distStats = await syncAllProvidersWithLivePools({ verifyLive: true, strictNoProxyFlag, allowWarpFallback: false });
      if (!distStats.distinctProxiesUsed) {
        const msg = "No live verified residential proxies available to distribute. Run Proxy Harvest first.";
        state.lastMessage = msg;
        return NextResponse.json({ success: false, stats: distStats, error: msg, message: msg }, { status: 400 });
      }
      const message = formatDistributionSummary(distStats, { prefix: "Verified and distributed" });
      state.lastDistribute = distStats;
      state.lastMessage = message;
      return NextResponse.json({ success: true, stats: distStats, message });
    }

    if (action === "sync") {
      const pools = await getProxyPools();
      syncHarvestedToResidentialFiles(pools, { strictNoProxyFlag });
      const distStats = await syncAllProvidersWithLivePools({ verifyLive: true, strictNoProxyFlag, allowWarpFallback: false });
      if (!distStats.distinctProxiesUsed) {
        const msg = "No live verified residential proxies available to sync. Run Proxy Harvest first.";
        state.lastMessage = msg;
        return NextResponse.json({ success: false, stats: distStats, error: msg, message: msg }, { status: 400 });
      }
      const message = formatDistributionSummary(distStats, { prefix: "Synced and bound" });
      state.lastDistribute = distStats;
      state.lastMessage = message;
      return NextResponse.json({ success: true, stats: distStats, message });
    }

    const numericTarget = Math.max(1, Math.min(Number(body.target) || 100, 8000));
    const numericMaxScan = Math.max(50, Math.min(Number(body.maxCandidates) || 50000, 850000));
    const loopMinutes = body.loopMinutes ?? body.loopIntervalMinutes ?? 15;
    const numericLoop = Number(loopMinutes) >= 0 ? Number(loopMinutes) : 0;
    const cleanFeeds = Array.isArray(body.customFeeds)
      ? body.customFeeds.map((f) => String(f).trim()).filter((f) => f.startsWith("http"))
      : state.customFeeds || [];

    state.targetCount = numericTarget;
    state.maxCandidates = numericMaxScan;
    state.customFeeds = cleanFeeds;
    state.loopIntervalMinutes = numericLoop;
    state.strictNoProxyFlag = strictNoProxyFlag;
    state.running = true;

    saveHarvesterConfig({
      running: numericLoop > 0,
      loopIntervalMinutes: numericLoop,
      targetCount: numericTarget,
      maxCandidates: numericMaxScan,
      strictNoProxyFlag,
      customFeeds: cleanFeeds,
    });

    scheduleNextLoop();
    executeHarvestCycle(numericTarget, numericMaxScan, cleanFeeds, strictNoProxyFlag);

    return NextResponse.json({
      success: true,
      running: true,
      targetCount: numericTarget,
      maxCandidates: numericMaxScan,
      customFeedsCount: cleanFeeds.length,
      loopIntervalMinutes: numericLoop,
      strictNoProxyFlag,
      message: `Harvester started: Target ${numericTarget} pure-residential proxies (scanning up to ${numericMaxScan} candidates)${numericLoop > 0 ? `, looping every ${numericLoop}m` : ""}. Running in background.`,
    });
  } catch (error) {
    console.error("Proxy harvest error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to control proxy harvester" },
      { status: 500 }
    );
  }
}
