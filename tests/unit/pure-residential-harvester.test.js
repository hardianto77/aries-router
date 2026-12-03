import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEVEN_DAY_TTL_MS,
  classifyAsnStrict,
  classifySourceKind,
  computeSevenDayLifecycle,
  isHarvestManagedPool,
  isProxyInCooldown,
  isPublicIPv4,
  loadCooldownMap,
  normalizeCandidateLine,
  recordCooldownProxies,
  subnet24,
  buildFairProviderAssignments,
  getMaxFailureStrikes,
  probeProxyDeep,
  applyProbeResultToPool,
} from "../../src/lib/network/pureResidentialHarvester.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "../..");

describe("pureResidentialHarvester: strict pure-residential validation", () => {
  it("blocks datacenter, hosting, VPN, Tor, reverse-DC, and education ASNs fail-closed", () => {
    assert.equal(classifyAsnStrict(null).ok, false);
    assert.equal(classifyAsnStrict({}).ok, false);
    assert.equal(classifyAsnStrict({ isp: "Hetzner Online GmbH", hosting: true }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "PT Telkom Indonesia", hosting: false, ipwho_type: "hosting" }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "Mullvad VPN", security_vpn: true }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "Tor Exit Node", security_tor: true }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "Universitas Indonesia", domain: "ui.ac.id" }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "DigitalOcean LLC", hosting: false }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "PT Atharva Telematika Persada", hosting: false }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "PT Telekomunikasi Indonesia", reverse: "vps-102.node.id" }).ok, false);
    assert.equal(classifyAsnStrict({ isp: "Some ISP", reverse: "ec2-1-2-3-4.compute.amazonaws.com" }).ok, false);
  });

  it("blocks proxy-flagged IPs when strictNoProxyFlag is enabled", () => {
    const flagged = { isp: "PT Telkom Indonesia", as: "AS7713", hosting: false, proxy: true };
    assert.equal(classifyAsnStrict(flagged, { strictNoProxyFlag: true }).ok, false);
    assert.equal(classifyAsnStrict({ ...flagged, security_proxy: true, proxy: false }, { strictNoProxyFlag: true }).ok, false);
    assert.equal(classifyAsnStrict(flagged, { strictNoProxyFlag: false }).ok, true);
  });

  it("accepts clean residential and mobile ISPs", () => {
    const resi = classifyAsnStrict({ isp: "PT Telekomunikasi Indonesia", as: "AS7713 Telkom", hosting: false, proxy: false });
    assert.equal(resi.ok, true);
    assert.equal(resi.networkClass, "residential");

    const mob = classifyAsnStrict({ isp: "Telkomsel", as: "AS23693", hosting: false, proxy: false, mobile: true });
    assert.equal(mob.ok, true);
    assert.equal(mob.networkClass, "mobile");
  });

  it("validates public IPv4s and rejects private/VPS/socks4/forbidden hosts", () => {
    assert.equal(isPublicIPv4("8.8.8.8"), true);
    assert.equal(isPublicIPv4("127.0.0.1"), false);
    assert.equal(isPublicIPv4("10.0.0.1"), false);
    assert.equal(isPublicIPv4("192.168.1.5"), false);
    assert.equal(isPublicIPv4("100.64.0.1"), false);
    assert.equal(isPublicIPv4("43.163.99.76"), false);

    assert.equal(normalizeCandidateLine("socks4://1.2.3.4:1080"), null);
    assert.equal(normalizeCandidateLine("http://de-fra.pvdata.host:8080"), null);
    assert.equal(normalizeCandidateLine("1.2.3.4:8080"), "http://1.2.3.4:8080");
    assert.equal(normalizeCandidateLine("socks5h://1.2.3.4:1080"), "socks5://1.2.3.4:1080");
    assert.equal(subnet24("180.244.12.34"), "180.244.12");
  });

  it("tracks 7-Day lifecycle, source kind, and 429/timeout cooldown store", () => {
    const t0 = Date.UTC(2026, 10, 20, 0, 0, 0);
    const lcFresh = computeSevenDayLifecycle({ firstVerifiedAt: new Date(t0).toISOString() }, t0 + 2 * 86400000);
    assert.equal(lcFresh.expired, false);
    assert.equal(lcFresh.remainingDays, 5);
    assert.equal(lcFresh.ageHours, 48);

    const lcExpired = computeSevenDayLifecycle({ firstVerifiedAt: new Date(t0).toISOString() }, t0 + SEVEN_DAY_TTL_MS + 1000);
    assert.equal(lcExpired.expired, true);
    assert.equal(lcExpired.remainingDays, 0);

    assert.equal(classifySourceKind("socks5://user:pass@1.2.3.4:42000"), "credentialed_isp");
    assert.equal(classifySourceKind("http://1.2.3.4:8080", { fromCustomFeed: true }), "custom_feed");
    assert.equal(classifySourceKind("http://1.2.3.4:8080"), "public_feed");

    const tmpFile = path.join(os.tmpdir(), `harv-cd-${process.pid}.json`);
    try {
      recordCooldownProxies([{ url: "http://1.2.3.4:8080", reason: "HTTP 429" }], 60000, tmpFile);
      const map = loadCooldownMap(Date.now(), tmpFile);
      assert.equal(isProxyInCooldown("http://1.2.3.4:8080", map), true);
      assert.equal(isProxyInCooldown("http://9.9.9.9:8080", map), false);
    } finally {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  });

  it("identifies harvested pools cleanly and verifies 7-Day runner + scheduler integration", () => {
    assert.equal(isHarvestManagedPool({ name: "Resi-1.2.3.4 (ID)" }), true);
    assert.equal(isHarvestManagedPool({ name: "seren-1_2_3_4_8080-[ID]" }), true);
    assert.equal(isHarvestManagedPool({ name: "Proxy-cron-0001" }), true);
    assert.equal(isHarvestManagedPool({ name: "custom-manual-pool" }), false);

    const perms = fs.readFileSync(path.join(root, "src/lib/auth/permissionPaths.js"), "utf8");
    const sidebar = fs.readFileSync(path.join(root, "src/shared/components/Sidebar.js"), "utf8");
    assert.equal(perms.includes("/api/residential-proxy"), false);
    assert.equal(sidebar.includes("/dashboard/residential-fresh"), false);
    assert.equal(sidebar.includes("/dashboard/auto-harvester"), true);
    assert.equal(fs.existsSync(path.join(root, "src/app/api/residential-proxy")), false);
    assert.equal(fs.existsSync(path.join(root, "src/app/(dashboard)/dashboard/residential-fresh")), false);
    const repoSrc = fs.readFileSync(path.join(root, "src/lib/db/repos/proxyPoolsRepo.js"), "utf8");
    assert.equal(repoSrc.includes("...data,"), true);
    const prhSrc = fs.readFileSync(path.join(root, "src/lib/network/pureResidentialHarvester.js"), "utf8");
    assert.equal(prhSrc.includes("new Socks5ProxyAgent(proxyUrl"), true);
    assert.equal(prhSrc.includes("probeProxyMultiPass"), true);
    assert.equal(prhSrc.includes("sec_checked"), true);
    assert.equal(prhSrc.includes("fast_verified_pool.txt"), false);
    const runnerSrc = fs.readFileSync(path.join(root, "src/lib/network/harvesterRunner.js"), "utf8");
    assert.equal(runnerSrc.includes("harvestRunId"), true);
    assert.equal(runnerSrc.includes("excludeUrls: previousUrls"), true);
    assert.equal(runnerSrc.includes("unhealthyManaged"), true);
    assert.equal(runnerSrc.includes("probeProxyMultiPass(proxyUrl, 2)"), true);
    const initSrc = fs.readFileSync(path.join(root, "src/shared/services/initializeApp.js"), "utf8");
    assert.equal(initSrc.includes("resumeHarvesterScheduler"), true);
  });

  it("distributes verified proxies fairly across providers while protecting hedged gateway bindings", () => {
    const proxies = [
      { proxyUrl: "socks5://1.1.1.1:1080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 140 },
      { proxyUrl: "http://2.2.2.2:8080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 250 },
      { proxyUrl: "http://3.3.3.3:8080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 400 },
      { proxyUrl: "http://9.9.9.9:8080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: true, latencyMs: 100 },
    ];
    const conns = [
      { id: "c1", provider: "venice", isActive: true },
      { id: "c2", provider: "coqui", isActive: true },
      { id: "c3", provider: "gemini-jio-farm", isActive: true },
      { id: "c4", provider: "gemini-jio-farm", isActive: true },
      { id: "c5", provider: "gemini-jio-farm", isActive: true },
      { id: "g1", provider: "glm", isActive: true },
      { id: "fp1", provider: "freepi", isActive: true, providerSpecificData: { connectionProxyUrl: "http://127.0.0.1:20188" } },
      { id: "loc", provider: "local-device", isActive: true },
      { id: "loc2", provider: "openai-compatible-chat-openhop", isActive: true },
    ];
    const plan = buildFairProviderAssignments(conns, proxies);
    assert.equal(plan.totalExternalConnections, 6);
    assert.equal(plan.distinctProxiesUsed, 3);
    assert.equal(plan.providerStats.venice.distinctProxies, 1);
    assert.equal(plan.providerStats.coqui.distinctProxies, 1);
    assert.equal(plan.providerStats["gemini-jio-farm"].distinctProxies, 3);
    assert.equal(plan.updates.some((u) => u.proxyUrl.includes("9.9.9.9")), false);
    assert.equal(plan.updates.some((u) => u.provider === "glm"), true);
    assert.equal(plan.updates.some((u) => u.provider === "freepi"), false);
    assert.equal(plan.updates.some((u) => u.provider === "local-device"), false);
    assert.equal(plan.updates.some((u) => u.provider === "openai-compatible-chat-openhop"), false);
    const ptSrc = fs.readFileSync(path.join(root, "src/lib/network/proxyTest.js"), "utf8");
    assert.equal(ptSrc.includes("Socks5ProxyAgent"), true);
    const rfSrc = fs.readFileSync(path.join(root, "src/app/api/residential-fresh/route.js"), "utf8");
    assert.equal(rfSrc.includes("distributeHarvestedFairlyToProviders"), true);
    const sdpSrc = fs.readFileSync(path.join(root, "src/app/api/providers/sync-direct-proxy/route.js"), "utf8");
    assert.equal(sdpSrc.includes("distributeHarvestedFairlyToProviders"), true);
    const tuSrc = fs.readFileSync(path.join(root, "src/app/api/providers/[id]/test/testUtils.js"), "utf8");
    assert.equal(tuSrc.includes("isHarvestManagedPool"), true);
  });

  it("integrates Proxy Harvest Start directly with Proxy Pools API and live UI polling", () => {
    const ppApi = fs.readFileSync(path.join(root, "src/app/api/proxy-pools/route.js"), "utf8");
    const ppIdApi = fs.readFileSync(path.join(root, "src/app/api/proxy-pools/[id]/route.js"), "utf8");
    const ppHarvApi = fs.readFileSync(path.join(root, "src/app/api/proxy-pools/harvest/route.js"), "utf8");
    const ppUi = fs.readFileSync(path.join(root, "src/app/(dashboard)/dashboard/proxy-pools/page.js"), "utf8");
    const harvApi = fs.readFileSync(path.join(root, "src/app/api/harvester/route.js"), "utf8");

    assert.equal(ppApi.includes('"socks5"'), true);
    assert.equal(ppApi.includes("connection?.isActive === false"), true);
    assert.equal(ppIdApi.includes('"socks5"'), true);
    assert.equal(ppHarvApi.includes("distributeHarvestedFairlyToProviders"), true);
    assert.equal(ppHarvApi.includes("probeProxyMultiPass"), true);
    assert.equal(harvApi.includes("totalPoolsCount"), true);
    assert.equal(harvApi.includes("executeHarvestCycle"), true);
    assert.equal(ppUi.includes("/api/harvester"), true);
    assert.equal(ppUi.includes("handleStartHarvest"), true);
    assert.equal(ppUi.includes("Pure-Resi"), true);

    const connRow = fs.readFileSync(path.join(root, "src/app/(dashboard)/dashboard/providers/[id]/ConnectionRow.js"), "utf8");
    const connCard = fs.readFileSync(path.join(root, "src/app/(dashboard)/dashboard/providers/components/ConnectionsCard.js"), "utf8");
    assert.equal(connRow.includes("Direct-Resi"), false);
    assert.equal(connCard.includes("Direct-Resi"), false);
    const provDetail = fs.readFileSync(path.join(root, "src/app/(dashboard)/dashboard/providers/[id]/page.js"), "utf8");
    assert.equal(provDetail.includes("refreshActiveProxyPools"), true);

    const slowFiltered = buildFairProviderAssignments(
      [{ id: "c1", provider: "venice", isActive: true }],
      [
        { proxyUrl: "socks5://1.1.1.1:1080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 220 },
        { proxyUrl: "socks5://2.2.2.2:1080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 350 },
        { proxyUrl: "socks5://3.3.3.3:1080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 480 },
        { proxyUrl: "http://9.9.9.9:8080", isActive: true, isResidential: true, ipType: "residential", proxyFlagged: false, latencyMs: 1700 },
      ]
    );
    assert.equal(slowFiltered.updates.some((u) => u.proxyUrl.includes("9.9.9.9")), false);
  });

  it("preserves 7-Day lifecycle across transient probe failures and supports deep Probe validation", async () => {
    const firstIso = "2026-11-25T00:00:00.000Z";
    const expIso = "2026-12-02T00:00:00.000Z";
    const credPool = {
      id: "pool-cred-1",
      name: "Resi-1.2.3.4 (ID)",
      proxyUrl: "socks5://user:pass@1.2.3.4:62000",
      sourceKind: "credentialed_isp",
      isActive: true,
      testStatus: "active",
      isResidential: true,
      consecutiveOk: 4,
      consecutiveFailures: 0,
      totalFailures: 0,
      firstVerifiedAt: firstIso,
      expiresAt: expIso,
      isp: "Telkom Indonesia",
      asn: "AS7713",
    };
    const pubPool = {
      ...credPool,
      id: "pool-pub-1",
      proxyUrl: "http://5.6.7.8:8080",
      sourceKind: "public_feed",
    };

    assert.equal(getMaxFailureStrikes(credPool), 3);
    assert.equal(getMaxFailureStrikes(pubPool), 2);

    const updates = [];
    const mockUpdate = async (id, data) => { updates.push({ id, ...data }); };

    // Strike 1 on credentialed_isp -> degraded (NOT deleted, 7-day timestamps preserved)
    const afterFail1 = await applyProbeResultToPool({
      pool: credPool,
      probeResult: { ok: false, verdict: "tls_failed", reason: "High jitter 1700ms", testedAt: "2026-11-28T01:00:00.000Z" },
      updateProxyPool: mockUpdate,
    });
    assert.equal(afterFail1.testStatus, "degraded");
    assert.equal(afterFail1.isActive, false);
    assert.equal(afterFail1.consecutiveFailures, 1);
    assert.equal(afterFail1.firstVerifiedAt, firstIso);
    assert.equal(afterFail1.expiresAt, expIso);

    // Next probe passes -> heals back to active with consecutiveFailures reset & 7-day window intact
    const afterHeal = await applyProbeResultToPool({
      pool: afterFail1,
      probeResult: {
        ok: true,
        verdict: "valid_residential",
        ingressIp: "1.2.3.4",
        egressIp: "1.2.3.4",
        latencyMs: 210,
        jitterMs: 35,
        countryCode: "ID",
        isp: "Telkom Indonesia",
        as: "AS7713",
        networkClass: "residential",
        proxyFlagged: false,
        testedAt: "2026-11-28T01:05:00.000Z",
      },
      updateProxyPool: mockUpdate,
    });
    assert.equal(afterHeal.testStatus, "active");
    assert.equal(afterHeal.isActive, true);
    assert.equal(afterHeal.consecutiveFailures, 0);
    assert.equal(afterHeal.consecutiveOk, 5);
    assert.equal(afterHeal.lastError, null);
    assert.equal(afterHeal.firstVerifiedAt, firstIso);
    assert.equal(afterHeal.expiresAt, expIso);

    // Invalid / private / VPS URLs fail closed cleanly in probeProxyDeep
    const badPrivate = await probeProxyDeep("http://127.0.0.1:8080");
    assert.equal(badPrivate.ok, false);
    assert.equal(badPrivate.verdict, "invalid_url");
    const badVps = await probeProxyDeep("http://43.163.99.76:8080");
    assert.equal(badVps.ok, false);
    assert.equal(badVps.verdict, "invalid_url");

    // Verify Probe API + UI + proxyFetch HTTPS guard wiring
    const harvApi = fs.readFileSync(path.join(root, "src/app/api/harvester/route.js"), "utf8");
    assert.equal(harvApi.includes("probeProxyDeep"), true);
    assert.equal(harvApi.includes("probeHarvestedPools"), true);
    assert.equal(harvApi.includes('action === "probe"'), true);
    assert.equal(harvApi.includes('action === "probe-all"'), true);

    const harvUi = fs.readFileSync(path.join(root, "src/app/(dashboard)/dashboard/auto-harvester/page.js"), "utf8");
    assert.equal(harvUi.includes("Probe All"), true);
    assert.equal(harvUi.includes("Probe Proxy"), true);
    assert.equal(harvUi.includes("probeOnePool"), true);

    const pfSrc = fs.readFileSync(path.join(root, "open-sse/utils/proxyFetch.js"), "utf8");
    assert.equal(pfSrc.includes('!targetUrl.startsWith("https://") && (res.status === 524 || res.status === 502 || res.status === 504)'), true);
  });
});
