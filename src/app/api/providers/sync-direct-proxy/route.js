import { NextResponse } from "next/server";
import {
  executeHarvestCycle,
  getHarvesterState,
  isPythonHarvestActive,
  tcpPrecheck,
  probeProxyMultiPass,
  lookupAsnBatch,
  classifyAsnStrict,
  classifySourceKind,
  parseProxyParts,
  isForbiddenProxyHost,
  runWithConcurrency,
  SEVEN_DAY_TTL_MS,
} from "@/lib/network/harvestCore.js";
import { syncAllProvidersWithLivePools, formatDistributionSummary } from "@/lib/network/providerProxySync.js";

export const dynamic = "force-dynamic";

/**
 * POST /api/providers/sync-direct-proxy
 *
 * Live-verifies residential proxies (importing only verified live entries from
 * residential_fresh_pool.json and running Proxy Harvest if still below minLive),
 * then binds them fairly across all external providers and strategies (never dead proxies).
 */
export async function POST(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch {}

    const targetProvider = body.provider ? String(body.provider).trim() : null;
    const minLive = Math.max(1, Math.min(Number(body.minLive) || 5, 50));
    const harvestIfLow = body.harvestIfLow !== false;
    // Import Proxy must never bind proxy-flagged, datacenter, or unverified dead proxies
    const strictNoProxyFlag = body.strictNoProxyFlag === false ? false : true;

    let distStats = await syncAllProvidersWithLivePools({
      targetProvider,
      verifyLive: true,
      strictNoProxyFlag,
      allowWarpFallback: false,
    });

    if (distStats?.error && distStats.ok === false) {
      return NextResponse.json(
        { success: false, distributed: distStats, error: distStats.error },
        { status: 400 }
      );
    }

    let addedCount = 0;
    if (harvestIfLow && distStats.liveVerifiedCount < minLive) {
      try {
        const fsMod = await import("node:fs");
        const { getProxyPools, createProxyPools } = await import("@/models");
        const poolJsonPath = "/home/ubuntu/.aries-router/residential_fresh_pool.json";
        if (fsMod.existsSync(poolJsonPath)) {
          const rawPool = JSON.parse(fsMod.readFileSync(poolJsonPath, "utf8") || "{}");
          const fileNodes = Array.isArray(rawPool?.nodes) ? rawPool.nodes : [];
          if (fileNodes.length > 0) {
            const existing = await getProxyPools().catch(() => []);
            const existingUrls = new Set(existing.map((p) => String(p.proxyUrl || "").toLowerCase()));
            const candidates = [];
            const deadFileStatuses = new Set(["error", "dead", "failed", "timeout", "degraded", "auth_failed", "datacenter_blocked", "proxy_flagged", "invalid", "offline"]);
            for (const n of fileNodes) {
              if (n?.isActive === false) continue;
              if (n?.proxyFlagged === true) continue;
              if (n?.isResidential === false || n?.ipType === "datacenter") continue;
              if (["proxy_flagged", "datacenter", "blocked_region"].includes(String(n?.networkClass || "").toLowerCase())) continue;
              if (deadFileStatuses.has(String(n?.testStatus || "").toLowerCase())) continue;
              if ((Number(n?.consecutiveFailures) || 0) > 0) continue;
              if (n?.lastError) continue;
              const u = String(n?.url || "").trim();
              const parsed = parseProxyParts(u);
              if (!parsed || isForbiddenProxyHost(parsed.host)) continue;
              if (existingUrls.has(parsed.proxyUrl.toLowerCase())) continue;
              existingUrls.add(parsed.proxyUrl.toLowerCase());
              candidates.push({ n, parsed });
            }

            const passed = [];
            const verifyGoal = Math.max(minLive * 2, 12);
            await runWithConcurrency(
              candidates.slice(0, 60),
              32,
              async ({ n, parsed }) => {
                if (passed.length >= verifyGoal) return;
                const tcp = await tcpPrecheck(parsed.proxyUrl, 2500);
                if (!tcp.ok || passed.length >= verifyGoal) return;
                const r = await probeProxyMultiPass(parsed.proxyUrl, 2, 5000, { requireAllPasses: true, requireStaticEgress: false });
                if (r?.ok) passed.push({ n, parsed, r });
              },
              () => passed.length >= verifyGoal
            );

            if (passed.length > 0) {
              const ips = Array.from(new Set(passed.flatMap((x) => [x.r.ingressIp, x.r.egressIp]).filter(Boolean)));
              const asnMap = ips.length ? await lookupAsnBatch(ips).catch(() => ({})) : {};
              const nowMs = Date.now();
              const nowIso = new Date(nowMs).toISOString();
              const expiresAt = new Date(nowMs + SEVEN_DAY_TTL_MS).toISOString();
              const toInsert = [];

              for (const { n, parsed, r } of passed) {
                const inInfo = asnMap[r.ingressIp] || (n.asn ? { isp: n.isp, as: n.asn, hosting: n.isResidential === false, proxy: Boolean(n.proxyFlagged) } : {});
                const egInfo = asnMap[r.egressIp] || (n.asn ? { isp: n.isp, as: n.asn, hosting: n.isResidential === false, proxy: Boolean(n.proxyFlagged) } : {});
                const inV = classifyAsnStrict(inInfo, { strictNoProxyFlag });
                const egV = classifyAsnStrict(egInfo, { strictNoProxyFlag });
                if (egV.proxyFlagged || inV.proxyFlagged || n?.proxyFlagged === true) continue;
                if (strictNoProxyFlag && (!inV.ok || !egV.ok || !inV.isResidential || !egV.isResidential)) continue;
                toInsert.push({
                  name: "Resi-" + (r.egressIp || "node") + " [" + (egInfo.countryCode || r.loc || n.countryCode || "XX") + "]",
                  proxyUrl: parsed.proxyUrl,
                  type: parsed.protocol === "socks5" ? "socks5" : "http",
                  isActive: true,
                  strictProxy: true,
                  noProxy: "127.0.0.1,localhost",
                  ingressIp: r.ingressIp || n.ingressIp || r.egressIp || null,
                  egressIp: r.egressIp || n.egressIp || null,
                  loc: egInfo.countryCode || r.loc || n.countryCode || "XX",
                  country: egInfo.country || n.country || null,
                  countryCode: egInfo.countryCode || r.loc || n.countryCode || "XX",
                  city: egInfo.city || null,
                  isp: (egInfo.isp || n.isp || "Residential").slice(0, 48),
                  asn: egInfo.as || n.asn || null,
                  networkClass: egV.networkClass || n.networkClass || "residential",
                  ipType: egV.ipType === "datacenter" ? "datacenter" : "residential",
                  isResidential: egV.ipType === "datacenter" ? false : true,
                  proxyFlagged: Boolean(egV.proxyFlagged || n.proxyFlagged),
                  latencyMs: r.latencyMs || n.latencyMs || 500,
                  jitterMs: r.jitterMs || 0,
                  stabilityPct: 100,
                  consecutiveOk: r.passesOk || 2,
                  consecutiveFailures: 0,
                  totalFailures: 0,
                  sourceKind: classifySourceKind(parsed.proxyUrl),
                  testStatus: "active",
                  lastError: null,
                  lastTestedAt: nowIso,
                  firstVerifiedAt: nowIso,
                  expiresAt,
                  harvestedBy: "proxy-harvest",
                });
              }
              if (toInsert.length > 0) {
                await createProxyPools(toInsert);
                addedCount += toInsert.length;
              }
            }
          }
        }
      } catch {}

      if (distStats.liveVerifiedCount + addedCount < minLive && !isPythonHarvestActive()) {
        const targetNeed = Math.max(12, minLive * 2);
        await executeHarvestCycle(targetNeed, 4500, [], strictNoProxyFlag);
        addedCount += getHarvesterState()?.lastAdded || 0;
      }

      // Reuse freshly verified pool rows without re-probing everything a second time
      if (addedCount > 0) {
        distStats = await syncAllProvidersWithLivePools({
          targetProvider,
          verifyLive: false,
          strictNoProxyFlag,
          allowWarpFallback: false,
        });
      }
    }

    if (!distStats.distinctProxiesUsed) {
      return NextResponse.json(
        {
          success: false,
          addedCount,
          distributed: distStats,
          error: "No live verified residential proxies found. Please run Proxy Harvest or check live pools and try again.",
        },
        { status: 400 }
      );
    }

    const baseMsg = formatDistributionSummary(distStats, {
      prefix: targetProvider ? "Imported and bound" : "Imported and bound",
      targetProvider,
    });
    const message = addedCount > 0 ? `${baseMsg.replace(/\.$/, "")} · +${addedCount} newly verified.` : baseMsg;

    return NextResponse.json({
      success: true,
      source: "proxy-harvest-live-verified",
      addedCount,
      verified: distStats.liveVerifiedCount,
      probed: distStats.liveVerifiedCount + (distStats.failedVerificationCount || 0),
      ...distStats,
      distributed: distStats,
      stats: {
        perProviderUnique: distStats.distinctProxiesUsed,
        activeProviders: distStats.providersCovered,
        healedDirectConnections: distStats.updatedConnections,
        providerStrategiesUpdated: distStats.providerStrategiesUpdated,
        warpBindings: distStats.warpBindings,
        warpLive: distStats.warpLive,
        warpEgressIp: distStats.warpEgressIp,
      },
      message,
    });
  } catch (error) {
    console.error("[sync-direct-proxy] route error:", error);
    return NextResponse.json(
      { success: false, error: String(error?.message || error || "Proxy import and sync failed").slice(0, 500) },
      { status: 500 }
    );
  }
}
