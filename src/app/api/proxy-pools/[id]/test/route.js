import { NextResponse } from "next/server";
import { getProxyPoolById, getProxyPools, updateProxyPool } from "@/models";
import { testProxyUrl } from "@/lib/network/proxyTest";
import { probePoolTarget, syncHarvestedToResidentialFiles } from "@/lib/network/harvestCore.js";
import { fetch as undiciFetch } from "undici";

export const dynamic = "force-dynamic";

async function testVercelRelay(relayUrl, timeoutMs = 10000) {
  const controller = new AbortController();
  const startedAt = Date.now();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await undiciFetch(relayUrl, {
      method: "GET",
      headers: {
        "x-relay-target": "https://httpbin.org",
        "x-relay-path": "/get",
      },
      signal: controller.signal,
    });
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      elapsedMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: err?.name === "AbortError" ? "Relay test timed out" : (err?.message || String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

// POST /api/proxy-pools/[id]/test - Test proxy pool entry accurately
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const proxyPool = await getProxyPoolById(id);

    if (!proxyPool) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const now = new Date().toISOString();
    if (proxyPool.type === "vercel" || proxyPool.type === "cloudflare" || proxyPool.type === "deno" || proxyPool.type === "netlify") {
      const result = await testVercelRelay(proxyPool.proxyUrl);
      await updateProxyPool(id, {
        testStatus: result.ok ? "active" : "error",
        lastTestedAt: now,
        lastError: result.ok ? null : (result.error || `Proxy test failed with status ${result.status}`),
        latencyMs: result.elapsedMs || proxyPool.latencyMs || null,
        isActive: result.ok,
      });
      return NextResponse.json({
        ok: result.ok,
        status: result.status,
        statusText: result.statusText || null,
        error: result.error || null,
        elapsedMs: result.elapsedMs || 0,
        testedAt: now,
      });
    }

    const res = await probePoolTarget({
      poolId: id,
      strictNoProxyFlag: proxyPool.strictProxy === true || proxyPool.isResidential === true,
    });
    const probe = res?.probe || {};
    const allPools = await getProxyPools().catch(() => []);
    syncHarvestedToResidentialFiles(allPools);

    return NextResponse.json({
      ok: Boolean(probe.ok),
      status: probe.status || (probe.ok ? 200 : 502),
      statusText: probe.ok ? "OK" : probe.verdict,
      error: probe.ok ? null : (probe.reason || "Proxy test failed"),
      elapsedMs: probe.latencyMs || 0,
      egressIp: probe.egressIp || null,
      isResidential: probe.isResidential ?? null,
      networkClass: probe.networkClass || null,
      isp: probe.isp || null,
      testedAt: probe.testedAt || now,
    });
  } catch (error) {
    console.log("Error testing proxy pool:", error);
    return NextResponse.json({ error: "Failed to test proxy pool" }, { status: 500 });
  }
}
