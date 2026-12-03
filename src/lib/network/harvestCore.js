// harvestCore.js — the single proxy-harvest backend for Aries Router.
// Adapted from github.com/serenhope/9router (src/app/api/harvester/route.js):
// fast TCP precheck + Cloudflare-trace probe, live-only pools, fair 1-on-1
// distribution to every provider connection (no group pools), simple prune.
// The legacy pureResidentialHarvester/harvesterRunner machinery is retired.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import os from "node:os";

export const SEVEN_DAY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const HARVEST_FEEDS = [
  "http://127.0.0.1:8811/aries_feed.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt",
  "https://raw.githubusercontent.com/litportnet/free-proxy-list/live/proxies/http.txt",
  "https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/http.txt",
  "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/http.txt",
  "https://raw.githubusercontent.com/tuanminpay/live-proxy/master/http.txt",
  "https://raw.githubusercontent.com/Moleway/Free-Proxy-List/main/http.txt",
  "https://raw.githubusercontent.com/VPSLabCloud/VPSLab-Free-Proxy-List/main/http_all.txt",
  "https://raw.githubusercontent.com/proxylist-to/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/stormsia/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/http/global/http_checked.txt",
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  "https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/http.txt",
  "https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-http.txt",
  "https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt",
  "https://raw.githubusercontent.com/proxmint/free-proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt",
  "https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/http.txt",
  "https://raw.githubusercontent.com/zevtyardt/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/http.txt",
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt",
  "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt",
];

const CONCURRENCY_LIMIT = 50;
export const PROBE_TIMEOUT_MS = 2500;
export const TCP_PRECHECK_TIMEOUT_MS = 800;
export const COOLDOWN_PATH = "/home/ubuntu/.aries-router/harvest_cooldown.json";
const POOL_JSON_PATH = "/home/ubuntu/.aries-router/residential_fresh_pool.json";

// providers that run their own per-account proxy system (freepi auto-parallel cron)
export const HEDGED_GATEWAY_PROVIDERS = new Set([
  "freepi",
  "openai-compatible-chat-9740f686-c63d-4c73-9802-d7653278f09c",
]);

export function tcpPrecheck(hostPort, timeoutMs = TCP_PRECHECK_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const [host, portStr] = hostPort.split(":");
    const port = Number(portStr);
    if (!host || !port) return resolve(false);
    const socket = new net.Socket();
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve(v);
      }
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    try {
      socket.connect(port, host);
    } catch {
      done(false);
    }
  });
}

async function probeOnce(hostPort, timeoutMs = PROBE_TIMEOUT_MS) {
  let dispatcher;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { ProxyAgent, fetch: undiciFetch } = await import("undici");
    dispatcher = new ProxyAgent({ uri: `http://${hostPort}`, connect: { timeout: timeoutMs } });
    const startedAt = Date.now();
    const res = await undiciFetch("https://1.1.1.1/cdn-cgi/trace", {
      dispatcher,
      signal: controller.signal,
      headers: { "User-Agent": "9Router" },
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false };
    const fields = {};
    for (const line of (await res.text()).split("\n")) {
      const idx = line.indexOf("=");
      if (idx > 0) fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return {
      ok: true,
      egressIp: fields.ip || null,
      loc: fields.loc || null,
      elapsedMs: Date.now() - startedAt,
    };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
    try { dispatcher?.destroy?.(); } catch {}
  }
}

// compatibility wrapper for legacy route callers
export async function probeProxyMultiPass(hostPort, passes = 1, timeoutMs = PROBE_TIMEOUT_MS) {
  const r = await probeOnce(hostPort, timeoutMs);
  if (!r.ok) return { ok: false, reason: "Probe failed: proxy dead or timeout" };
  return { ok: true, egressIp: r.egressIp, latencyMs: r.elapsedMs, loc: r.loc };
}

export async function runWithConcurrency(items, concurrency, fn) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const idx = index++;
      await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
}

export function subnet24(ip) {
  const parts = String(ip || "").split(".");
  if (parts.length !== 4) return ip;
  return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
}

export function classifySourceKind(url) {
  return "public-feed";
}

export function classifyAsnStrict() {
  // ASN gating retired with the legacy harvester; 9router trusts live egress probes.
  return { ok: true, networkClass: "residential" };
}

export async function lookupAsnBatch() {
  return {};
}

const _cooldown = { at: 0, map: new Map() };
function loadCooldown() {
  try {
    if (Date.now() - _cooldown.at > 60000) {
      _cooldown.map = new Map(Object.entries(JSON.parse(fs.readFileSync(COOLDOWN_PATH, "utf8") || "{}")));
      _cooldown.at = Date.now();
    }
  } catch {
    _cooldown.map = new Map();
  }
  return _cooldown.map;
}
export function recordCooldownProxies(entries = []) {
  try {
    const m = loadCooldown();
    for (const e of entries) m.set(e.url, { reason: e.reason || "rate_limited", at: Date.now() });
    fs.writeFileSync(COOLDOWN_PATH, JSON.stringify(Object.fromEntries(m)));
    _cooldown.at = 0;
  } catch {}
}
export function clearCooldownProxy() {}
export function loadCooldownMap() { return loadCooldown(); }
function isCool(url) {
  const e = loadCooldown().get(String(url || "").toLowerCase());
  return Boolean(e && Date.now() - (e.at || 0) < 3600000);
}

export async function fetchFeedCandidates(target = 50, maxScan = 1000, customFeeds = []) {
  const candidates = new Set();
  const numericMax = Math.max(50, Math.min(Number(maxScan) || 1000, 50000));
  const candidateLimit = Math.max(numericMax, target * 15);
  const activeFeeds = [
    ...HARVEST_FEEDS,
    ...(Array.isArray(customFeeds) ? customFeeds : []).filter((u) => typeof u === "string" && u.startsWith("http")),
  ];
  await Promise.allSettled(
    activeFeeds.map(async (url) => {
      try {
        const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(4000) });
        if (!res.ok) return;
        for (const line of (await res.text()).split("\n")) {
          let clean = line.trim();
          if (!clean || clean.startsWith("#")) continue;
          clean = clean.replace(/^(?:https?|socks[45]):\/\//i, "").trim();
          if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}$/.test(clean)) candidates.add(clean);
        }
      } catch {}
    })
  );
  return Array.from(candidates).sort(() => Math.random() - 0.5).slice(0, candidateLimit);
}

export function isHarvestManagedPool(pool) {
  if (!pool) return false;
  const n = String(pool.name || "");
  return (
    pool.harvestedBy === "proxy-harvest" ||
    n.startsWith("9r-") ||
    n.startsWith("Resi-") ||
    n.startsWith("harvest-") ||
    n.startsWith("seren-") ||
    n.startsWith("FreeProxy-") ||
    n.startsWith("Proxy-cron-") ||
    pool.resiManager === true
  );
}

function isLocalBaseUrl(u) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(String(u || ""));
}

// ---- fair 1-on-1 distribution: live pools -> every external provider connection
export async function distributeHarvestedFairlyToProviders({ getProxyPools, getProviderConnections, updateProviderConnection }) {
  const [pools, conns] = await Promise.all([
    getProxyPools(),
    getProviderConnections().catch(() => []),
  ]);
  const clean = (pools || []).filter(
    (p) =>
      p?.proxyUrl &&
      p?.isActive !== false &&
      (p?.testStatus == null || p?.testStatus === "active" || p?.testStatus === "working") &&
      !(Number(p?.consecutiveFailures) > 0) &&
      !p?.lastError &&
      !isCool(p.proxyUrl)
  );
  const byProv = new Map();
  for (const c of conns || []) {
    if (!c || c.isActive === false) continue;
    if (HEDGED_GATEWAY_PROVIDERS.has(c.provider)) continue; // own per-account system
    const bUrl = String(c?.providerSpecificData?.baseUrl || c?.baseUrl || "");
    if (isLocalBaseUrl(bUrl)) continue;
    if (!byProv.has(c.provider)) byProv.set(c.provider, []);
    byProv.get(c.provider).push(c);
  }
  const providers = Array.from(byProv.keys()).sort((a, b) => byProv.get(a).length - byProv.get(b).length);
  const updates = [];
  const providerStats = {};
  const K = clean.length;
  if (K > 0) {
    providers.forEach((prov, pIdx) => {
      const list = byProv.get(prov);
      const urls = new Set();
      let minLat = Infinity, maxLat = 0;
      list.forEach((conn, cIdx) => {
        const picked = clean[(pIdx + cIdx) % K];
        const psd = conn.providerSpecificData || {};
        const next = { ...psd, connectionProxyEnabled: true, proxyPoolId: null, connectionProxyUrl: picked.proxyUrl };
        updates.push({ id: conn.id, psd: next, url: picked.proxyUrl, lat: picked.latencyMs || null });
        urls.add(picked.proxyUrl);
        const l = picked.latencyMs;
        if (Number.isFinite(l) && l > 0) {
          minLat = Math.min(minLat, l);
          maxLat = Math.max(maxLat, l);
        }
      });
      providerStats[prov] = {
        connections: list.length,
        distinctProxies: urls.size,
        minLatencyMs: Number.isFinite(minLat) ? minLat : null,
        maxLatencyMs: maxLat || null,
      };
    });
  }
  if (updates.length > 0 && typeof updateProviderConnection === "function") {
    for (const u of updates) {
      try {
        await updateProviderConnection(u.id, {
          providerSpecificData: u.psd,
          connectionProxyEnabled: true,
          proxyPoolId: null,
          connectionProxyUrl: u.url,
          testStatus: "active",
          lastError: null,
        });
      } catch {}
    }
  }
  return {
    updatedConnections: updates.length,
    totalExternalConnections: providers.reduce((s, p) => s + byProv.get(p).length, 0),
    distinctProxiesUsed: clean.length,
    providersCovered: Object.keys(providerStats).length,
    providerStats,
    groupProxyPoolsCreated: 0,
  };
}

// ---- prune: re-probe managed pools, delete dead ones
export async function pruneAndVerifyHarvestedPools({ getProxyPools, deleteProxyPools, getProviderConnections = null, strictNoProxyFlag = true }) {
  const pools = (await getProxyPools().catch(() => [])) || [];
  let deleted = 0;
  let kept = 0;
  let deadOrRateLimited = 0;
  let datacenterBlocked = 0;
  const cooldownEntries = [];
  await runWithConcurrency(pools, 16, async (p) => {
    const bare = String(p.proxyUrl || "").replace(/^https?:\/\//i, "");
    if (!bare) return;
    const aliveTcp = await tcpPrecheck(bare, 1500);
    const probe = aliveTcp ? await probeOnce(bare, 3500) : { ok: false };
    if (!probe.ok) {
      cooldownEntries.push({ url: p.proxyUrl, reason: "dead_or_timeout" });
      await deleteProxyPools([p.id]).catch(() => {});
      deleted += 1;
      deadOrRateLimited += 1;
    } else {
      kept += 1;
    }
  });
  if (cooldownEntries.length) recordCooldownProxies(cooldownEntries);
  return { deleted, kept, deadOrRateLimited, datacenterBlocked, expiredSevenDay: 0 };
}

// ---- sync live pools to residential_fresh_pool.json (kept for downstream readers)
export function syncHarvestedToResidentialFiles(pools = []) {
  try {
    const activeResi = (pools || [])
      .filter((p) => p?.isActive !== false && p?.proxyUrl && p?.isResidential === true)
      .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
      .slice(0, 80)
      .map((p) => ({
        url: p.proxyUrl,
        maskedUrl: p.proxyUrl,
        ingressIp: p.ingressIp || p.egressIp || null,
        egressIp: p.egressIp || null,
        latencyMs: p.latencyMs || 500,
        jitterMs: p.jitterMs || 0,
        country: p.country || p.loc || null,
        countryCode: p.countryCode || p.loc || null,
        networkClass: "residential",
        isResidential: true,
        verifiedAt: new Date().toISOString(),
      }));
    fs.mkdirSync(path.dirname(POOL_JSON_PATH), { recursive: true });
    fs.writeFileSync(
      POOL_JSON_PATH,
      JSON.stringify({ updatedAt: new Date().toISOString(), count: activeResi.length, nodes: activeResi }, null, 2)
    );
    return { count: activeResi.length };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

// ---- background harvester state (9router style, global singleton)
if (!global._nineHarvesterState) {
  global._nineHarvesterState = {
    running: false,
    loopIntervalMinutes: 0,
    targetCount: 5,
    maxCandidates: 1000,
    customFeeds: [],
    timer: null,
    lastRunAt: null,
    lastAdded: 0,
    lastTested: 0,
    lastPruned: 0,
    lastDistribute: null,
    lastMessage: "Idle",
    history: [],
  };
}
export const state = global._nineHarvesterState;

export function getHarvesterState() {
  return { ...state, _inCycle: undefined };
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

export async function executeHarvestCycle(target = 5, maxScan = 1000, customFeeds = []) {
  if (state._inCycle) return;
  state._inCycle = true;
  state.lastRunAt = new Date().toISOString();
  state.lastMessage = "Fetching fresh proxy candidate feeds...";
  try {
    const existingPools = await (await import("@/models")).getProxyPools();
    const existingUrls = new Set(existingPools.map((p) => p.proxyUrl?.toLowerCase().trim()));
    const existingEgressIps = new Set(existingPools.map((p) => p.egressIp?.toLowerCase().trim()).filter(Boolean));
    const candidates = await fetchFeedCandidates(target, maxScan, customFeeds);
    const unadded = candidates.filter((c) => !existingUrls.has(`http://${c}`) && !existingUrls.has(`https://${c}`));
    state.lastMessage = `Scanning ${unadded.length} candidate proxies (found ${candidates.length} total)...`;
    let addedCount = 0;
    let scannedCount = 0;
    const liveProxies = [];
    await runWithConcurrency(unadded, CONCURRENCY_LIMIT, async (hostPort) => {
      if (!state.running && state.loopIntervalMinutes === 0) return;
      if (addedCount >= target) return;
      const tcpAlive = await tcpPrecheck(hostPort);
      scannedCount += 1;
      if (!tcpAlive) {
        if (scannedCount % 15 === 0) {
          state.lastMessage = `Scanning: ${scannedCount}/${unadded.length} tested (${addedCount}/${target} live proxies imported)...`;
        }
        return;
      }
      const proxyUrl = `http://${hostPort}`;
      try {
        const result = await probeOnce(hostPort);
        if (result?.ok && addedCount < target) {
          const egressIp = result.egressIp ? String(result.egressIp).toLowerCase().trim() : null;
          if (egressIp && existingEgressIps.has(egressIp)) return;
          if (egressIp) existingEgressIps.add(egressIp);
          const locSuffix = result.loc ? `-[${result.loc}]` : "";
          const { createProxyPool } = await import("@/models");
          await createProxyPool({
            name: `9r-${hostPort.replace(":", "_")}${locSuffix}`,
            proxyUrl,
            type: "http",
            isActive: true,
            strictProxy: false,
            noProxy: "",
            egressIp: egressIp || null,
            loc: result.loc || null,
            testStatus: "active",
            lastTestedAt: new Date().toISOString(),
            latencyMs: result.elapsedMs,
            isResidential: true,
            ipType: "residential",
            harvestedBy: "proxy-harvest",
          });
          addedCount += 1;
          liveProxies.push({ hostPort, latencyMs: result.elapsedMs, egressIp, loc: result.loc });
        }
      } catch {
      } finally {
        state.lastAdded = addedCount;
        state.lastMessage = `Scanning: ${scannedCount}/${unadded.length} tested (${addedCount}/${target} live proxies imported)...`;
      }
    });
    state.lastAdded = addedCount;
    state.lastTested = unadded.length;
    const lats = liveProxies.map((p) => p.latencyMs).filter((n) => Number.isFinite(n) && n > 0);
    state.avgLatencyMs = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null;
    state.lastMessage = `Finished: Added ${addedCount} live proxies (tested ${unadded.length}).`;
    state.history = [{ at: new Date().toISOString(), added: addedCount, tested: unadded.length, proxies: liveProxies.slice(0, 10) }, ...(state.history || [])].slice(0, 10);
    // auto: sync files + distribute to all providers right after every cycle
    try {
      const m = await import("@/models");
      const pools = await m.getProxyPools();
      syncHarvestedToResidentialFiles(pools);
      const dist = await distributeHarvestedFairlyToProviders({
        getProxyPools: m.getProxyPools,
        getProviderConnections: m.getProviderConnections,
        updateProviderConnection: m.updateProviderConnection,
      });
      state.lastDistribute = dist;
      state.lastMessage += ` · auto-distributed ${dist.distinctProxiesUsed} live proxies to ${dist.providersCovered} providers (${dist.totalExternalConnections} conns).`;
    } catch (e) {
      state.lastMessage += ` · auto-distribute failed: ${e?.message || e}`;
    }
  } catch (err) {
    state.lastMessage = `Cycle failed: ${err.message}`;
  } finally {
    state._inCycle = false;
    if (state.loopIntervalMinutes === 0) state.running = false;
  }
}

export async function probePoolTarget({ poolId, proxyUrl, saveIfValid = false }) {
  const m = await import("@/models");
  let pool = null;
  let url = proxyUrl;
  if (poolId) {
    pool = await m.getProxyPoolById(poolId);
    url = pool?.proxyUrl;
  }
  const bare = String(url || "").replace(/^https?:\/\//i, "");
  if (!bare) return { success: false, error: "no proxy url" };
  const aliveTcp = await tcpPrecheck(bare, 1500);
  const r = aliveTcp ? await probeOnce(bare, 3500) : { ok: false, reason: "TCP connect failed/timeout" };
  const probe = {
    ok: Boolean(r.ok),
    latencyMs: r.ok ? r.elapsedMs : null,
    egressIp: r.ok ? r.egressIp : null,
    loc: r.ok ? r.loc || null : null,
    message: r.ok ? `Live (${r.elapsedMs}ms, egress ${r.egressIp})` : (r.reason || "Probe failed: proxy dead or timeout"),
  };
  if (poolId) {
    try {
      const j = pool.data || pool;
      const dd = typeof j === "object" && j.data ? j.data : j;
      dd.testStatus = probe.ok ? "active" : "error";
      dd.lastError = probe.ok ? null : probe.message;
      dd.latencyMs = probe.latencyMs;
      dd.lastTestedAt = new Date().toISOString();
      await m.updateProxyPool(poolId, { testStatus: dd.testStatus, data: dd, isActive: probe.ok ? 1 : pool.isActive });
    } catch {}
  }
  let created = null;
  if (!poolId && probe.ok && saveIfValid) {
    try {
      created = await m.createProxyPool({
        name: `9r-${bare.replace(":", "_")}${probe.loc ? `-[${probe.loc}]` : ""}`,
        proxyUrl: `http://${bare}`,
        type: "http",
        isActive: true,
        strictProxy: false,
        noProxy: "",
        egressIp: probe.egressIp,
        loc: probe.loc,
        testStatus: "active",
        lastTestedAt: new Date().toISOString(),
        latencyMs: probe.latencyMs,
        isResidential: true,
        ipType: "residential",
        harvestedBy: "proxy-harvest",
      });
    } catch {}
  }
  return { success: true, probe, pool: created || pool || null };
}

export async function probeAllPools() {
  const m = await import("@/models");
  const pools = (await m.getProxyPools().catch(() => [])) || [];
  const results = [];
  let passed = 0;
  let failed = 0;
  await runWithConcurrency(pools, 16, async (p) => {
    const r = await probePoolTarget({ poolId: p.id });
    if (r.probe?.ok) passed += 1;
    else failed += 1;
    results.push({ id: p.id, name: p.name, probe: r.probe });
  });
  return {
    results,
    summary: { passed, failed, total: pools.length },
    message: `Probe validation finished: ${passed} live, ${failed} failed (of ${pools.length}).`,
  };
}

export async function executePruneCycle() {
  const m = await import("@/models");
  const stats = await pruneAndVerifyHarvestedPools({
    getProxyPools: m.getProxyPools,
    deleteProxyPools: m.deleteProxyPools,
    strictNoProxyFlag: true,
  });
  state.lastPruned = stats.deleted;
  try {
    const pools = await m.getProxyPools();
    syncHarvestedToResidentialFiles(pools);
    const dist = await distributeHarvestedFairlyToProviders({
      getProxyPools: m.getProxyPools,
      getProviderConnections: m.getProviderConnections,
      updateProviderConnection: m.updateProviderConnection,
    });
    state.lastDistribute = dist;
    state.lastMessage = `Pruned: deleted ${stats.deleted} dead, kept ${stats.kept} live · distributed ${dist.distinctProxiesUsed} live proxies to ${dist.providersCovered} providers.`;
  } catch (e) {
    state.lastMessage = `Pruned: deleted ${stats.deleted} dead, kept ${stats.kept} live.`;
  }
  return stats;
}
