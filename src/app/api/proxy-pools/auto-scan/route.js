import { NextResponse } from "next/server";
import { getProxyPools, deleteProxyPools, getProviderConnections, updateProviderConnection, updateProxyPool } from "@/models";
import {
  syncHarvestedToResidentialFiles,
  probeProxyMultiPass,
  lookupAsnBatch,
  classifyAsnStrict,
  tcpPrecheck,
  isForbiddenProxyHost,
  parseProxyParts,
  PROBE_TIMEOUT_MS,
  TCP_PRECHECK_TIMEOUT_MS,
} from "@/lib/network/harvestCore.js";
import { fetch as undiciFetch } from "undici";
import { syncAllProvidersWithLivePools } from "@/lib/network/providerProxySync.js";

export const dynamic = "force-dynamic";
const PINNED_POOL_IDS = new Set(["warp-local-40000"]);

if (!global._autoProxyScannerState) {
  global._autoProxyScannerState = {
    running: false,
    intervalMinutes: 15,
    timer: null,
    inCycle: false,
    lastRunAt: null,
    lastScanned: 0,
    lastPruned: 0,
    lastMessage: "Idle",
  };
}

const scannerState = global._autoProxyScannerState;

export async function executeAutoScanCycle() {
  if (scannerState.inCycle) return;
  scannerState.inCycle = true;
  scannerState.lastRunAt = new Date().toISOString();
  scannerState.lastMessage = "Scanning proxy pools health...";

  try {
    const [pools, connections] = await Promise.all([
      getProxyPools(),
      getProviderConnections(),
    ]);

    const boundIds = new Set(
      connections
        .map((c) => c?.providerSpecificData?.proxyPoolId)
        .filter(Boolean)
    );

    let deadCount = 0;
    const deadIds = [];
    const liveCandidates = [];

    const BATCH_SIZE = 16;
    for (let i = 0; i < pools.length; i += BATCH_SIZE) {
      if (!scannerState.running) break;
      const chunk = pools.slice(i, i + BATCH_SIZE);
      await Promise.all(
        chunk.map(async (pool) => {
          if (PINNED_POOL_IDS.has(pool.id)) return;
          const isBound = boundIds.has(pool.id);
          const parsed = parseProxyParts(pool.proxyUrl);
          if (!parsed || isForbiddenProxyHost(parsed.host)) {
            if (!isBound) {
              deadIds.push(pool.id);
              deadCount += 1;
            }
            return;
          }

          try {
            const tcp = await tcpPrecheck(parsed.proxyUrl, TCP_PRECHECK_TIMEOUT_MS);
            const res = tcp.ok
              ? await probeProxyMultiPass(parsed.proxyUrl, 2, PROBE_TIMEOUT_MS, { requireAllPasses: false, requireStaticEgress: false })
              : { ok: false, reason: "TCP connect timeout/refused" };

            if (!res?.ok) {
              const prevFails = Number(pool.consecutiveFailures) || 0;
              const nextFails = prevFails + 1;
              const hardDead = res.authFailed || nextFails >= 2 || (!res.rateLimited && /TCP connect|ECONNREFUSED|ENOTFOUND|Invalid/i.test(String(res.reason || "")));
              if (!isBound && hardDead) {
                deadIds.push(pool.id);
                deadCount += 1;
              } else {
                await updateProxyPool(pool.id, {
                  isActive: false,
                  testStatus: res.rateLimited ? "degraded" : "error",
                  lastError: res.reason || "Probe failed",
                  consecutiveFailures: nextFails,
                  totalFailures: (Number(pool.totalFailures) || 0) + 1,
                  consecutiveOk: 0,
                  lastTestedAt: new Date().toISOString(),
                });
              }
            } else {
              liveCandidates.push({ pool, res });
            }
          } catch {
            if (!isBound && (Number(pool.consecutiveFailures) || 0) >= 1) {
              deadIds.push(pool.id);
              deadCount += 1;
            }
          }
        })
      );
    }

    const ips = Array.from(new Set(liveCandidates.flatMap((x) => [x.res.ingressIp, x.res.egressIp]).filter(Boolean)));
    const asnMap = ips.length ? await lookupAsnBatch(ips).catch(() => ({})) : {};
    const nowIso = new Date().toISOString();

    for (const { pool, res } of liveCandidates) {
      const egInfo = res.egressIp ? (asnMap[res.egressIp] || {}) : {};
      const egV = classifyAsnStrict(egInfo, { strictNoProxyFlag: pool.strictProxy === true || pool.isResidential === true });
      const nextOk = (Number(pool.consecutiveOk) || 0) + 1;
      await updateProxyPool(pool.id, {
        isActive: true,
        testStatus: "active",
        lastError: null,
        latencyMs: res.latencyMs || null,
        jitterMs: res.jitterMs ?? null,
        ingressIp: res.ingressIp || pool.ingressIp || null,
        egressIp: res.egressIp || pool.egressIp || null,
        loc: res.loc || egInfo.countryCode || pool.loc || null,
        countryCode: egInfo.countryCode || pool.countryCode || null,
        isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : (pool.isp || null),
        asn: egInfo.as || pool.asn || null,
        networkClass: egV.networkClass !== "unverified" ? egV.networkClass : (pool.networkClass || "unverified"),
        ipType: egV.ipType !== "unverified" ? egV.ipType : (pool.ipType || "unverified"),
        isResidential: egV.ipType !== "unverified" ? egV.isResidential : Boolean(pool.isResidential),
        consecutiveOk: nextOk,
        consecutiveFailures: 0,
        lastTestedAt: nowIso,
      }).catch(() => {});
    }

    if (deadIds.length > 0) {
      await deleteProxyPools(deadIds);
    }
    const remaining = await getProxyPools().catch(() => []);
    syncHarvestedToResidentialFiles(remaining);
    await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
    if (deadIds.length > 0) {
      await syncAllProvidersWithLivePools({ verifyLive: false }).catch(() => {});
    }

    scannerState.lastScanned = pools.length;
    scannerState.lastPruned = deadCount;
    scannerState.lastMessage = `Scan complete: Checked ${pools.length} proxies (${liveCandidates.length} live), auto-deleted ${deadCount} dead.`;
  } catch (err) {
    scannerState.lastMessage = `Scan error: ${err.message}`;
  } finally {
    scannerState.inCycle = false;
  }
}

function scheduleScanner() {
  if (scannerState.timer) {
    clearInterval(scannerState.timer);
    scannerState.timer = null;
  }
  if (scannerState.running && scannerState.intervalMinutes > 0) {
    const ms = scannerState.intervalMinutes * 60 * 1000;
    scannerState.timer = setInterval(() => {
      if (scannerState.running) {
        executeAutoScanCycle();
      }
    }, ms);
    if (typeof scannerState.timer.unref === "function") scannerState.timer.unref();
  }
}

export async function GET() {
  return NextResponse.json({
    running: scannerState.running,
    intervalMinutes: scannerState.intervalMinutes,
    lastRunAt: scannerState.lastRunAt,
    lastScanned: scannerState.lastScanned,
    lastPruned: scannerState.lastPruned,
    lastMessage: scannerState.lastMessage,
  });
}

export async function POST(request) {
  try {
    let body = {};
    try { body = await request.json(); } catch {}

    const { action, interval = 15 } = body;

    if (action === "stop") {
      scannerState.running = false;
      if (scannerState.timer) {
        clearInterval(scannerState.timer);
        scannerState.timer = null;
      }
      scannerState.lastMessage = "Auto-scanner paused.";
      return NextResponse.json({ success: true, running: false, message: scannerState.lastMessage });
    }

    const numericInterval = Math.max(1, Math.min(Number(interval) || 15, 1440));
    scannerState.intervalMinutes = numericInterval;
    scannerState.running = true;

    scheduleScanner();

    setTimeout(() => {
      executeAutoScanCycle().catch((err) => {
        console.error("executeAutoScanCycle error:", err);
      });
    }, 100);

    return NextResponse.json({
      success: true,
      running: true,
      intervalMinutes: numericInterval,
      message: `Auto-scan active: Checking every ${numericInterval}m and auto-deleting dead proxies.`,
    });
  } catch (error) {
    console.error("Auto scan proxy error:", error);
    return NextResponse.json({ error: error?.message || "Failed to control auto scanner" }, { status: 500 });
  }
}
