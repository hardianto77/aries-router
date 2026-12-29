import { NextResponse } from "next/server";
import { createProxyPool, getProviderConnections, getProxyPools } from "@/models";

export const dynamic = "force-dynamic";

function toBoolean(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

const VALID_PROXY_TYPES = ["http", "socks5", "socks5h", "residential", "url-relay", "vercel", "cloudflare", "deno", "netlify"];

function normalizeProxyPoolInput(body = {}) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const proxyUrl = typeof body?.proxyUrl === "string" ? body.proxyUrl.trim() : "";
  const noProxy = typeof body?.noProxy === "string" ? body.noProxy.trim() : "";
  const isActive = body?.isActive === undefined ? true : body.isActive === true;
  const strictProxy = body?.strictProxy === true;
  const type = VALID_PROXY_TYPES.includes(body?.type) ? body.type : "http";

  if (!name) {
    return { error: "Name is required" };
  }

  if (!proxyUrl) {
    return { error: "Proxy URL is required" };
  }

  return { name, proxyUrl, noProxy, isActive, strictProxy, type };
}

function buildUsageMap(connections = []) {
  const usageMap = new Map();

  for (const connection of connections) {
    if (connection?.isActive === false) continue;
    const proxyPoolId = connection?.providerSpecificData?.proxyPoolId;
    if (!proxyPoolId) continue;

    usageMap.set(proxyPoolId, (usageMap.get(proxyPoolId) || 0) + 1);
  }

  return usageMap;
}

// GET /api/proxy-pools - List proxy pools
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const isActive = toBoolean(searchParams.get("isActive"));
    const includeUsage = searchParams.get("includeUsage") === "true";
    const slim = searchParams.get("slim") === "1";

    const filter = {};
    if (isActive !== undefined) {
      filter.isActive = isActive;
    }

    const rawProxyPools = await getProxyPools(filter);
    const proxyPools = slim
      ? rawProxyPools.map((p) => ({
          id: p.id,
          name: p.name,
          proxyUrl: p.proxyUrl,
          noProxy: p.noProxy,
          type: p.type,
          isActive: p.isActive,
          testStatus: p.testStatus,
          countryCode: p.countryCode || p.loc || null,
          loc: p.loc || p.countryCode || null,
          isp: p.isp || null,
          latencyMs: p.latencyMs ?? null,
          isResidential: p.isResidential === true,
          harvestedBy: p.harvestedBy || null,
          resiManager: p.resiManager === true,
        }))
      : rawProxyPools;

    if (!includeUsage) {
      return NextResponse.json({ proxyPools });
    }

    const connections = await getProviderConnections();
    const usageMap = buildUsageMap(connections);

    const enrichedProxyPools = proxyPools.map((pool) => ({
      ...pool,
      boundConnectionCount: usageMap.get(pool.id) || 0,
    }));

    return NextResponse.json({ proxyPools: enrichedProxyPools });
  } catch (error) {
    console.log("Error fetching proxy pools:", error);
    return NextResponse.json({ error: "Failed to fetch proxy pools" }, { status: 500 });
  }
}

// POST /api/proxy-pools - Create proxy pool
const RAW_PROXY_TYPES = new Set(["http", "socks5", "socks5h"]);

export async function POST(request) {
  try {
    const body = await request.json();
    const normalized = normalizeProxyPoolInput(body);

    if (normalized.error) {
      return NextResponse.json({ error: normalized.error }, { status: 400 });
    }

    const poolData = { ...normalized };
    if (RAW_PROXY_TYPES.has(poolData.type) && poolData.isActive !== false) {
      const {
        parseProxyParts,
        isForbiddenProxyHost,
        tcpPrecheck,
        probeProxyMultiPass,
        lookupAsnBatch,
        classifyAsnStrict,
        classifySourceKind,
        SEVEN_DAY_TTL_MS,
      } = await import("@/lib/network/harvestCore.js");
      const parsed = parseProxyParts(poolData.proxyUrl);
      if (!parsed || isForbiddenProxyHost(parsed.host)) {
        return NextResponse.json(
          { error: "Invalid or forbidden proxy URL. Dead, private, or loopback proxies cannot be saved." },
          { status: 400 }
        );
      }
      const tcp = await tcpPrecheck(parsed.proxyUrl, 4000);
      const probe = tcp.ok
        ? await probeProxyMultiPass(parsed.proxyUrl, 2, 7000, { requireAllPasses: true, requireStaticEgress: false })
        : { ok: false, reason: "TCP connect failed or timed out" };
      if (!probe?.ok) {
        return NextResponse.json(
          { error: `Proxy failed live verification (${probe?.reason || "unreachable"}). Dead proxies cannot be added.` },
          { status: 400 }
        );
      }
      const ips = Array.from(new Set([probe.ingressIp, probe.egressIp].filter(Boolean)));
      const asnMap = ips.length ? await lookupAsnBatch(ips).catch(() => ({})) : {};
      const egInfo = asnMap[probe.egressIp] || {};
      const egV = classifyAsnStrict(egInfo, { strictNoProxyFlag: false });
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      poolData.proxyUrl = parsed.proxyUrl;
      poolData.type = parsed.protocol === "socks5" ? "socks5" : "http";
      poolData.testStatus = "active";
      poolData.lastError = null;
      poolData.lastTestedAt = nowIso;
      poolData.firstVerifiedAt = nowIso;
      poolData.expiresAt = new Date(nowMs + SEVEN_DAY_TTL_MS).toISOString();
      poolData.latencyMs = probe.latencyMs || 500;
      poolData.jitterMs = probe.jitterMs || 0;
      poolData.ingressIp = probe.ingressIp || null;
      poolData.egressIp = probe.egressIp || null;
      poolData.loc = egInfo.countryCode || probe.loc || null;
      poolData.country = egInfo.country || null;
      poolData.countryCode = egInfo.countryCode || probe.loc || null;
      poolData.city = egInfo.city || null;
      poolData.isp = egInfo.isp ? String(egInfo.isp).slice(0, 48) : null;
      poolData.asn = egInfo.as || null;
      poolData.networkClass = egV.networkClass || "unverified";
      poolData.ipType = egV.ipType || "unverified";
      poolData.isResidential = egV.isResidential === true;
      poolData.proxyFlagged = Boolean(egV.proxyFlagged);
      poolData.consecutiveOk = probe.passesOk || 2;
      poolData.consecutiveFailures = 0;
      poolData.sourceKind = classifySourceKind(parsed.proxyUrl);
    }

    const proxyPool = await createProxyPool(poolData);
    return NextResponse.json({ proxyPool }, { status: 201 });
  } catch (error) {
    console.log("Error creating proxy pool:", error);
    return NextResponse.json({ error: "Failed to create proxy pool" }, { status: 500 });
  }
}
