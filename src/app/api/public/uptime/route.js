import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver";
import { getCombos } from "@/lib/db/repos/combosRepo";
import { getSettings } from "@/lib/localDb";
import { keyAccessFromColumns } from "@/shared/utils/keyAccess.js";
import { parseAllowedModels, matchesAllowedModels } from "@/lib/db/repos/apiKeysRepo";
import { buildModelsList } from "@/app/api/v1/models/route";

export const dynamic = "force-dynamic";

const WINDOW_CACHE_TTL_MS = 30_000;
const SUMMARY_CACHE_TTL_MS = 300_000; // 7d/30d rollup refreshed every 5m
const CACHE_KEY = "__ariesPublicUptimeFastCacheV7";
// Restrict Homepage uptime measurements strictly to real client requests coming through
// Aries Router API key endpoints (/v1/* or /api/v1/*) using active API keys.
const API_KEY_ENDPOINT_USAGE_CLAUSE = `
  model IS NOT NULL AND model != ''
  AND apiKey IN (SELECT key FROM apiKeys WHERE isActive = 1 AND key IS NOT NULL AND key != '')
  AND (endpoint LIKE '/v1/%' OR endpoint LIKE '/api/v1/%')
`;

function getActiveEndpointAllowedScope(db) {
  let hasUnrestrictedKey = false;
  const combinedPatterns = new Set();
  let keyCount = 0;
  try {
    const rows = db.all("SELECT accessRestricted, accessAllow, allowedModels FROM apiKeys WHERE isActive = 1");
    keyCount = rows.length;
    if (rows.length === 0) {
      hasUnrestrictedKey = true;
    } else {
      for (const row of rows) {
        const access = keyAccessFromColumns(row?.accessRestricted, row?.accessAllow);
        const pats = access.allow.length ? access.allow : parseAllowedModels(row?.allowedModels);
        if (!pats || pats.length === 0) {
          hasUnrestrictedKey = true;
          break;
        }
        for (const p of pats) combinedPatterns.add(p);
      }
    }
  } catch {
    hasUnrestrictedKey = true;
  }
  return {
    keyCount,
    hasUnrestrictedKey,
    patterns: Array.from(combinedPatterns),
  };
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Cache-Control": "public, max-age=15, stale-while-revalidate=60",
};

const WINDOW_CONFIG = {
  "24h": { hours: 24, bucketCount: 24, mode: "hour" },
  "7d": { hours: 24 * 7, bucketCount: 7, mode: "day" },
  "30d": { hours: 24 * 30, bucketCount: 30, mode: "day" },
};

function getCache() {
  if (!globalThis[CACHE_KEY]) {
    globalThis[CACHE_KEY] = {
      windows: new Map(),
      rollup: null,
      combos: null,
      meta: null,
      refreshing: new Set(),
    };
  }
  return globalThis[CACHE_KEY];
}

function isOkStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  return s === "ok" || s === "success" || s === "200" || /^2\d\d$/.test(s);
}

function isCancelledStatus(status) {
  return String(status || "").trim() === "499";
}

function pct(up, down) {
  const total = up + down;
  if (total <= 0) return null;
  return Math.round((up / total) * 10000) / 100;
}

function statusFromStats(up, down, bars = [], lastRequestIso = null, windowKey = "24h", recent15Entry = null, recent30Entry = null) {
  const total = up + down;
  if (total <= 0) return "unknown";

  const ageMs = lastRequestIso ? Date.now() - new Date(lastRequestIso).getTime() : Infinity;
  const staleHours = ageMs / 3600_000;
  const overallRate = (up / total) * 100;

  // Live traffic health takes priority (15m window first, then 30m window)
  const liveEntry = (recent15Entry && (recent15Entry.up + recent15Entry.down) >= 3)
    ? recent15Entry
    : (recent30Entry && (recent30Entry.up + recent30Entry.down) >= 3)
      ? recent30Entry
      : null;
  if (liveEntry) {
    const rTotal = liveEntry.up + liveEntry.down;
    const recentRate = (liveEntry.up / rTotal) * 100;
    if (recentRate >= 85) return "operational";
    if (recentRate >= 60) return "degraded";
    return "down";
  }

  // Healthy high-volume models in current window stay operational
  if (total >= 100 && overallRate >= 95) return "operational";

  // Small / stale probe spikes with no recent traffic are reported as Idle ("unknown")
  if (windowKey === "24h" && ((staleHours > 1 && total < 30) || (staleHours > 1.5 && total < 60))) return "unknown";
  if (total < 5) {
    if (up > 0 && up / total >= 0.5) return "operational";
    return "unknown";
  }

  if (Array.isArray(bars) && bars.length > 0) {
    const active = bars.filter((b) => Array.isArray(b) && (b[0] + b[1]) > 0);
    const tailCount = windowKey === "24h" ? 3 : 2;
    const recent = active.slice(-tailCount);
    let rUp = 0;
    let rDown = 0;
    for (const [u, d] of recent) { rUp += u; rDown += d; }
    if (rUp + rDown >= 20) {
      const recentRate = (rUp / (rUp + rDown)) * 100;
      if (recentRate >= 90) return "operational";
      if (recentRate >= 65) return "degraded";
      if (windowKey === "24h" && staleHours > 2) return "unknown";
      return "down";
    }
  }

  if (windowKey === "24h" && staleHours > 2 && up === 0) return "unknown";
  if (overallRate >= 90) return "operational";
  if (overallRate >= 65) return "degraded";
  return windowKey === "24h" && staleHours > 2 ? "unknown" : "down";
}

function buildBucketKeys(windowKey, nowMs) {
  const cfg = WINDOW_CONFIG[windowKey];
  const keys = [];
  if (cfg.mode === "hour") {
    const endHour = Math.floor(nowMs / 3600_000) * 3600_000;
    for (let i = cfg.bucketCount - 1; i >= 0; i--) {
      keys.push(new Date(endHour - i * 3600_000).toISOString().slice(0, 13));
    }
  } else {
    const endDay = Math.floor(nowMs / 86_400_000) * 86_400_000;
    for (let i = cfg.bucketCount - 1; i >= 0; i--) {
      keys.push(new Date(endDay - i * 86_400_000).toISOString().slice(0, 10));
    }
  }
  return keys;
}

function sortMonitors(list) {
  const rank = { down: 0, degraded: 1, operational: 2, unknown: 3 };
  return list.sort((a, b) => {
    const aHas = a.requests > 0 ? 0 : 1;
    const bHas = b.requests > 0 ? 0 : 1;
    if (aHas !== bHas) return aHas - bHas;
    if (aHas === 0 && b.requests !== a.requests) return b.requests - a.requests;
    const ra = rank[a.status] ?? 9;
    const rb = rank[b.status] ?? 9;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
}

function summarize(list) {
  let operational = 0, degraded = 0, down = 0, unknown = 0;
  let totalRequests = 0, totalErrors = 0;
  let uptimeSum = 0, uptimeCount = 0;
  for (const item of list) {
    if (item.status === "operational") operational++;
    else if (item.status === "degraded") degraded++;
    else if (item.status === "down") down++;
    else unknown++;
    totalRequests += item.requests;
    totalErrors += item.errors;
    if (typeof item.uptime === "number") {
      uptimeSum += item.uptime;
      uptimeCount++;
    }
  }
  const overallUp = Math.max(0, totalRequests - totalErrors);
  return {
    total: list.length,
    operational,
    degraded,
    down,
    unknown,
    totalRequests,
    totalErrors,
    avgUptime: uptimeCount > 0 ? Math.round((uptimeSum / uptimeCount) * 100) / 100 : null,
    successRate: totalRequests > 0 ? Math.round((overallUp / totalRequests) * 10000) / 100 : null,
  };
}

async function getRollup7d30d(db, force = false) {
  const cache = getCache();
  const nowMs = Date.now();
  if (!force && cache.rollup && nowMs - cache.rollup.at < SUMMARY_CACHE_TTL_MS) {
    return cache.rollup.map;
  }
  const since7 = new Date(nowMs - 7 * 86_400_000).toISOString();
  const since30 = new Date(nowMs - 30 * 86_400_000).toISOString();
  const map = new Map();

  const ensure = (name) => {
    let e = map.get(name);
    if (!e) { e = { up7: 0, down7: 0, up30: 0, down30: 0 }; map.set(name, e); }
    return e;
  };

  for (const r of db.all(
    `SELECT model, status, COUNT(*) AS cnt FROM usageHistory WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE} GROUP BY model, status`,
    [since7]
  )) {
    if (isCancelledStatus(r.status)) continue;
    const e = ensure(r.model);
    if (isOkStatus(r.status)) e.up7 += Number(r.cnt) || 0;
    else e.down7 += Number(r.cnt) || 0;
  }

  for (const r of db.all(
    `SELECT model, status, COUNT(*) AS cnt FROM usageHistory WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE} GROUP BY model, status`,
    [since30]
  )) {
    if (isCancelledStatus(r.status)) continue;
    const e = ensure(r.model);
    if (isOkStatus(r.status)) e.up30 += Number(r.cnt) || 0;
    else e.down30 += Number(r.cnt) || 0;
  }

  cache.rollup = { at: nowMs, map };
  return map;
}

async function computeWindowPayload(windowKey, includeRollup = true) {
  const cache = getCache();
  const nowMs = Date.now();
  const cfg = WINDOW_CONFIG[windowKey];
  const db = await getAdapter();

  if (!cache.combos || nowMs - cache.combos.at > SUMMARY_CACHE_TTL_MS) {
    const combos = await getCombos().catch(() => []);
    cache.combos = { at: nowMs, list: combos };
  }
  if (!cache.meta || nowMs - cache.meta.at > 60_000) {
    const settings = await getSettings().catch(() => ({}));
    let activeKeyCount = 0;
    try {
      const kRow = db.get("SELECT COUNT(*) AS c FROM apiKeys WHERE isActive = 1");
      activeKeyCount = Number(kRow?.c) || 0;
    } catch {}
    cache.meta = {
      at: nowMs,
      requireApiKey: settings?.requireApiKey !== false,
      activeKeyCount,
      endpointHint: settings?.customEndpointUrl || null,
    };
  }

  const combos = cache.combos.list;
  const comboMeta = new Map();
  for (const c of combos) {
    if (!c?.name) continue;
    comboMeta.set(c.name, Array.isArray(c.models) ? c.models.length : 0);
  }

  // Pull live Models & Combos exposed by the Dashboard API Keys endpoint (/v1/models),
  // filtered by active API key scopes.
  const endpointScope = getActiveEndpointAllowedScope(db);
  const catalogEntries = await buildModelsList(["llm"], { skipDynamicFetch: true }).catch(() => []);
  const scopedEntries = endpointScope.hasUnrestrictedKey
    ? catalogEntries
    : endpointScope.patterns.length > 0
      ? catalogEntries.filter((entry) => matchesAllowedModels(endpointScope.patterns, entry.id))
      : [];

  const bucketKeys = buildBucketKeys(windowKey, nowMs);
  const bucketIndex = new Map(bucketKeys.map((k, i) => [k, i]));
  const windowSince = new Date(nowMs - cfg.hours * 3600_000).toISOString();
  const sliceLen = cfg.mode === "hour" ? 13 : 10;

  const rows = db.all(
    `SELECT model, substr(timestamp, 1, ${sliceLen}) AS bk, status, COUNT(*) AS cnt, MAX(timestamp) AS maxTs
     FROM usageHistory
     WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE}
     GROUP BY model, bk, status`,
    [windowSince]
  );

  const stats = new Map();
  const statsByLower = new Map();
  const ensure = (name) => {
    let e = stats.get(name);
    if (!e) {
      e = {
        up: 0, down: 0,
        lastRequest: null,
        buckets: new Array(bucketKeys.length),
      };
      stats.set(name, e);
      statsByLower.set(name.toLowerCase(), e);
    }
    return e;
  };

  for (const r of rows) {
    if (isCancelledStatus(r.status)) continue;
    const cnt = Number(r.cnt) || 0;
    if (cnt <= 0) continue;
    const e = ensure(r.model);
    const ok = isOkStatus(r.status);
    if (ok) e.up += cnt;
    else e.down += cnt;
    if (r.maxTs && (!e.lastRequest || r.maxTs > e.lastRequest)) e.lastRequest = r.maxTs;
    const idx = bucketIndex.get(r.bk);
    if (idx !== undefined) {
      let tuple = e.buckets[idx];
      if (!tuple) { tuple = [0, 0]; e.buckets[idx] = tuple; }
      if (ok) tuple[0] += cnt;
      else tuple[1] += cnt;
    }
  }

  const rollupMap = includeRollup && cache.rollup ? cache.rollup.map : await getRollup7d30d(db, false);
  const rollupByLower = new Map();
  for (const [k, v] of rollupMap.entries()) {
    rollupByLower.set(k.toLowerCase(), v);
  }
  const recent15Since = new Date(nowMs - 15 * 60_000).toISOString();
  const mapRecent15 = new Map();
  const mapRecent15ByLower = new Map();
  for (const r of db.all(
    `SELECT model, status, COUNT(*) AS cnt FROM usageHistory WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE} GROUP BY model, status`,
    [recent15Since]
  )) {
    if (isCancelledStatus(r.status)) continue;
    let x = mapRecent15.get(r.model);
    if (!x) {
      x = { up: 0, down: 0 };
      mapRecent15.set(r.model, x);
      mapRecent15ByLower.set(r.model.toLowerCase(), x);
    }
    if (isOkStatus(r.status)) x.up += Number(r.cnt) || 0;
    else x.down += Number(r.cnt) || 0;
  }

  const recentSince = new Date(nowMs - 30 * 60_000).toISOString();
  const mapRecent30 = new Map();
  const mapRecent30ByLower = new Map();
  for (const r of db.all(
    `SELECT model, status, COUNT(*) AS cnt FROM usageHistory WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE} GROUP BY model, status`,
    [recentSince]
  )) {
    if (isCancelledStatus(r.status)) continue;
    let x = mapRecent30.get(r.model);
    if (!x) {
      x = { up: 0, down: 0 };
      mapRecent30.set(r.model, x);
      mapRecent30ByLower.set(r.model.toLowerCase(), x);
    }
    if (isOkStatus(r.status)) x.up += Number(r.cnt) || 0;
    else x.down += Number(r.cnt) || 0;
  }

  const since24 = windowKey === "24h" ? null : new Date(nowMs - 24 * 3600_000).toISOString();
  const map24 = new Map();
  const map24ByLower = new Map();
  if (since24) {
    for (const r of db.all(
      `SELECT model, status, COUNT(*) AS cnt FROM usageHistory WHERE timestamp >= ? AND ${API_KEY_ENDPOINT_USAGE_CLAUSE} GROUP BY model, status`,
      [since24]
    )) {
      if (isCancelledStatus(r.status)) continue;
      let x = map24.get(r.model);
      if (!x) {
        x = { up: 0, down: 0 };
        map24.set(r.model, x);
        map24ByLower.set(r.model.toLowerCase(), x);
      }
      if (isOkStatus(r.status)) x.up += Number(r.cnt) || 0;
      else x.down += Number(r.cnt) || 0;
    }
  }

  const buildItem = (name, type, memberCount) => {
    const lower = name.toLowerCase();
    const e = stats.get(name) || statsByLower.get(lower);
    const up = e ? e.up : 0;
    const down = e ? e.down : 0;
    const roll = rollupMap.get(name) || rollupByLower.get(lower);
    const h24 = windowKey === "24h" ? { up, down } : (map24.get(name) || map24ByLower.get(lower) || { up: 0, down: 0 });
    const rec15 = mapRecent15.get(name) || mapRecent15ByLower.get(lower) || null;
    const rec30 = mapRecent30.get(name) || mapRecent30ByLower.get(lower) || null;
    const hasTraffic = up + down > 0;
    const bars = hasTraffic ? Array.from({ length: bucketKeys.length }, (_, i) => e.buckets[i] || [0, 0]) : [];
    return {
      name,
      type,
      memberCount,
      status: statusFromStats(up, down, bars, e ? e.lastRequest : null, windowKey, rec15, rec30),
      uptime: pct(up, down),
      uptime24h: pct(h24.up, h24.down),
      uptime7d: roll ? pct(roll.up7, roll.down7) : pct(up, down),
      uptime30d: roll ? pct(roll.up30, roll.down30) : pct(up, down),
      requests: up + down,
      errors: down,
      lastRequest: e ? e.lastRequest : null,
      bars,
    };
  };

  const rawCombos = [];
  const rawModels = [];
  for (const entry of scopedEntries) {
    if (!entry?.id) continue;
    if (entry.owned_by === "combo") {
      rawCombos.push(buildItem(entry.id, "combo", comboMeta.get(entry.id) || 0));
    } else {
      rawModels.push(buildItem(entry.id, "model", 0));
    }
  }

  const comboList = sortMonitors(rawCombos);
  const modelList = sortMonitors(rawModels);

  const comboSummary = summarize(comboList);
  const activeAll = [...comboList, ...modelList];
  const combinedSummary = summarize(activeAll);

  const recentCutoffMs = nowMs - 6 * 3600_000;
  const recentlyActive = windowKey === "24h"
    ? activeAll.filter((it) => it.lastRequest && new Date(it.lastRequest).getTime() >= recentCutoffMs && it.requests >= 3)
    : activeAll.filter((it) => it.requests >= 3);
  const overallPool = recentlyActive.length > 0 ? summarize(recentlyActive) : combinedSummary;

  const payload = {
    status: overallPool.down > 0 && overallPool.operational === 0
      ? "down"
      : overallPool.down > 0 || overallPool.degraded > 0
        ? "degraded"
        : overallPool.operational > 0
          ? "operational"
          : "unknown",
    window: windowKey,
    windowHours: cfg.hours,
    generatedAt: new Date(nowMs).toISOString(),
    requireApiKey: cache.meta.requireApiKey,
    activeKeyCount: cache.meta.activeKeyCount,
    endpointHint: cache.meta.endpointHint,
    buckets: bucketKeys,
    operational: combinedSummary.operational,
    degraded: combinedSummary.degraded,
    down: combinedSummary.down,
    unknown: combinedSummary.unknown,
    summary: combinedSummary,
    combos: comboList,
    models: modelList,
  };

  cache.windows.set(windowKey, { at: nowMs, payload });
  return payload;
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const rawWindow = String(searchParams.get("window") || "24h").toLowerCase();
    const windowKey = WINDOW_CONFIG[rawWindow] ? rawWindow : "24h";
    const cache = getCache();
    const nowMs = Date.now();
    const cached = cache.windows.get(windowKey);

    if (cached) {
      const age = nowMs - cached.at;
      if (age >= WINDOW_CACHE_TTL_MS && !cache.refreshing.has(windowKey)) {
        cache.refreshing.add(windowKey);
        setTimeout(() => {
          computeWindowPayload(windowKey, true)
            .catch(() => {})
            .finally(() => cache.refreshing.delete(windowKey));
        }, 0);
      }
      return NextResponse.json(cached.payload, { headers: CORS_HEADERS });
    }

    const needAsyncRollup = !cache.rollup;
    const payload = await computeWindowPayload(windowKey, !needAsyncRollup);
    if (needAsyncRollup) {
      setTimeout(async () => {
        try {
          const db = await getAdapter();
          await getRollup7d30d(db, true);
          await computeWindowPayload(windowKey, true);
        } catch {}
      }, 0);
    }
    return NextResponse.json(payload, { headers: CORS_HEADERS });
  } catch (error) {
    console.error("[public/uptime] Error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to load status" },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
