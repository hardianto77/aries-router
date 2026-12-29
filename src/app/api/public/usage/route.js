import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver";
import { getApiKeyByKey, parseAllowedModels, utcDayKey } from "@/lib/db/repos/apiKeysRepo";

export const dynamic = "force-dynamic";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, x-api-key, Content-Type, Accept",
  "Cache-Control": "no-store",
};

const PERIOD_MAP = {
  "24h": { hours: 24, mode: "hour", bucketCount: 24 },
  "7d": { hours: 24 * 7, mode: "day", bucketCount: 7 },
  "30d": { hours: 24 * 30, mode: "day", bucketCount: 30 },
  all: { hours: null, mode: "day", bucketCount: 30 },
};

const RATE_STORE_KEY = "__ariesPublicUsageFailLimit";
const FAIL_WINDOW_MS = 60_000;
const MAX_FAILS_PER_MIN = 30;

function getClientIp(request) {
  return (
    request.headers.get("x-aries-real-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
    "unknown"
  );
}

function isRateLimited(ip) {
  const store = globalThis[RATE_STORE_KEY] || (globalThis[RATE_STORE_KEY] = new Map());
  const now = Date.now();
  const entry = store.get(ip);
  if (!entry || now - entry.start > FAIL_WINDOW_MS) return false;
  return entry.count >= MAX_FAILS_PER_MIN;
}

function recordFailure(ip) {
  const store = globalThis[RATE_STORE_KEY] || (globalThis[RATE_STORE_KEY] = new Map());
  const now = Date.now();
  const entry = store.get(ip);
  if (!entry || now - entry.start > FAIL_WINDOW_MS) {
    store.set(ip, { start: now, count: 1 });
  } else {
    entry.count += 1;
  }
  if (store.size > 5000) {
    for (const [k, v] of store.entries()) {
      if (now - v.start > FAIL_WINDOW_MS) store.delete(k);
    }
  }
}

function extractApiKey(request) {
  const auth = request.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const xKey = request.headers.get("x-api-key");
  if (xKey) return xKey.trim();
  const { searchParams } = new URL(request.url);
  const qKey = searchParams.get("key");
  return qKey ? qKey.trim() : "";
}

function maskKey(key) {
  if (!key || key.length <= 10) return "***";
  return `${key.slice(0, 7)}...${key.slice(-4)}`;
}

function isOkStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  return s === "ok" || s === "success" || s === "200" || /^2\d\d$/.test(s);
}

function isCancelledStatus(status) {
  return String(status || "").trim() === "499";
}

function buildEmptyTimeline(periodKey, nowMs) {
  const cfg = PERIOD_MAP[periodKey];
  const list = [];
  if (cfg.mode === "hour") {
    const endHour = Math.floor(nowMs / 3600_000) * 3600_000;
    for (let i = cfg.bucketCount - 1; i >= 0; i--) {
      const start = endHour - i * 3600_000;
      const iso = new Date(start).toISOString();
      list.push({
        key: iso.slice(0, 13),
        bucket: iso.slice(0, 13) + ":00:00Z",
        label: iso.slice(11, 16),
        requests: 0, ok: 0, errors: 0, cancelled: 0, tokens: 0, cost: 0,
      });
    }
  } else {
    const endDay = Math.floor(nowMs / 86_400_000) * 86_400_000;
    for (let i = cfg.bucketCount - 1; i >= 0; i--) {
      const start = endDay - i * 86_400_000;
      const day = new Date(start).toISOString().slice(0, 10);
      list.push({
        key: day,
        bucket: day,
        label: day.slice(5),
        requests: 0, ok: 0, errors: 0, cancelled: 0, tokens: 0, cost: 0,
      });
    }
  }
  return list;
}

export async function GET(request) {
  const ip = getClientIp(request);
  if (isRateLimited(ip)) {
    return NextResponse.json(
      { error: { code: "rate_limited", message: "Too many failed lookups. Please wait a minute and try again." } },
      { status: 429, headers: CORS_HEADERS }
    );
  }

  const rawKey = extractApiKey(request);
  if (!rawKey) {
    return NextResponse.json(
      {
        error: {
          code: "invalid_api_key",
          message: "Authentication required. Provide an API key via Authorization: Bearer <key> header or ?key=<key>.",
          type: "authentication_error",
        },
      },
      { status: 401, headers: CORS_HEADERS }
    );
  }

  try {
    const keyRow = await getApiKeyByKey(rawKey);
    if (!keyRow) {
      recordFailure(ip);
      return NextResponse.json(
        {
          error: {
            code: "invalid_api_key",
            message: "API key not found. Verify the key from Endpoint & Key and try again.",
            type: "authentication_error",
          },
        },
        { status: 401, headers: CORS_HEADERS }
      );
    }

    const { searchParams } = new URL(request.url);
    const rawPeriod = String(searchParams.get("period") || "7d").toLowerCase();
    const periodKey = PERIOD_MAP[rawPeriod] ? rawPeriod : "7d";
    const cfg = PERIOD_MAP[periodKey];
    const nowMs = Date.now();
    const sinceIso = cfg.hours ? new Date(nowMs - cfg.hours * 3600_000).toISOString() : "1970-01-01T00:00:00.000Z";

    const db = await getAdapter();

    // Summary aggregate for this key
    const rows = db.all(
      `SELECT
         substr(timestamp, 1, 10) AS dayKey,
         substr(timestamp, 1, 13) AS hourKey,
         model,
         status,
         COUNT(*) AS cnt,
         SUM(COALESCE(promptTokens, 0)) AS promptTokens,
         SUM(COALESCE(completionTokens, 0)) AS completionTokens,
         SUM(COALESCE(cost, 0)) AS cost,
         MAX(timestamp) AS maxTs
       FROM usageHistory
       WHERE apiKey = ? AND timestamp >= ?
       GROUP BY dayKey, hourKey, model, status`,
      [rawKey, sinceIso]
    );

    const timeline = buildEmptyTimeline(periodKey, nowMs);
    const timelineMap = new Map(timeline.map((b) => [b.key, b]));
    const modelMap = new Map();

    let requests = 0, ok = 0, errors = 0, cancelled = 0;
    let promptTokens = 0, completionTokens = 0, cost = 0;
    let lastUsedAt = null;

    for (const r of rows) {
      const cnt = Number(r.cnt) || 0;
      const pTok = Number(r.promptTokens) || 0;
      const cTok = Number(r.completionTokens) || 0;
      const tTok = pTok + cTok;
      const rCost = Number(r.cost) || 0;
      const rOk = isOkStatus(r.status);
      const rCancel = isCancelledStatus(r.status);

      requests += cnt;
      if (rCancel) cancelled += cnt;
      else if (rOk) ok += cnt;
      else errors += cnt;

      promptTokens += pTok;
      completionTokens += cTok;
      cost += rCost;
      if (r.maxTs && (!lastUsedAt || r.maxTs > lastUsedAt)) lastUsedAt = r.maxTs;

      const tKey = cfg.mode === "hour" ? r.hourKey : r.dayKey;
      const bucket = timelineMap.get(tKey);
      if (bucket) {
        bucket.requests += cnt;
        if (rCancel) bucket.cancelled += cnt;
        else if (rOk) bucket.ok += cnt;
        else bucket.errors += cnt;
        bucket.tokens += tTok;
        bucket.cost += rCost;
      }

      const mName = String(r.model || "unknown").trim() || "unknown";
      let mEntry = modelMap.get(mName);
      if (!mEntry) {
        mEntry = { model: mName, requests: 0, ok: 0, errors: 0, cancelled: 0, tokens: 0, cost: 0, lastUsedAt: null };
        modelMap.set(mName, mEntry);
      }
      mEntry.requests += cnt;
      if (rCancel) mEntry.cancelled += cnt;
      else if (rOk) mEntry.ok += cnt;
      else mEntry.errors += cnt;
      mEntry.tokens += tTok;
      mEntry.cost += rCost;
      if (r.maxTs && (!mEntry.lastUsedAt || r.maxTs > mEntry.lastUsedAt)) mEntry.lastUsedAt = r.maxTs;
    }

    const models = Array.from(modelMap.values())
      .map((m) => {
        const denom = m.ok + m.errors;
        return {
          ...m,
          cost: Math.round(m.cost * 1_000_000) / 1_000_000,
          successRate: denom > 0 ? Math.round((m.ok / denom) * 10000) / 100 : null,
        };
      })
      .sort((a, b) => b.requests - a.requests)
      .slice(0, 12);

    const recentRaw = db.all(
      `SELECT timestamp, model, endpoint, status,
              COALESCE(promptTokens, 0) AS promptTokens,
              COALESCE(completionTokens, 0) AS completionTokens,
              COALESCE(cost, 0) AS cost
       FROM usageHistory
       WHERE apiKey = ?
       ORDER BY timestamp DESC
       LIMIT 20`,
      [rawKey]
    );

    const recent = recentRaw.map((r) => {
      const pTok = Number(r.promptTokens) || 0;
      const cTok = Number(r.completionTokens) || 0;
      return {
        timestamp: r.timestamp,
        model: r.model || "unknown",
        endpoint: r.endpoint || "/v1/chat/completions",
        status: String(r.status || "unknown"),
        ok: isOkStatus(r.status),
        cancelled: isCancelledStatus(r.status),
        promptTokens: pTok,
        completionTokens: cTok,
        totalTokens: pTok + cTok,
        cost: Math.round((Number(r.cost) || 0) * 1_000_000) / 1_000_000,
      };
    });

    const today = utcDayKey();
    const spentToday = keyRow.costDay === today ? Number(keyRow.costSpent) || 0 : 0;
    const allowedParsed = parseAllowedModels(keyRow.allowedModels);
    const isWildcard = allowedParsed === "*" || allowedParsed === null;
    const allowedModelsCount = Array.isArray(allowedParsed) ? allowedParsed.length : 0;
    const isExpired = keyRow.expiresAt ? new Date(keyRow.expiresAt).getTime() < nowMs : false;
    const denom = ok + errors;

    return NextResponse.json(
      {
        period: periodKey,
        generatedAt: new Date(nowMs).toISOString(),
        key: {
          name: keyRow.name || "API Key",
          maskedKey: maskKey(rawKey),
          isActive: keyRow.isActive !== false && keyRow.isActive !== 0,
          isExpired,
          createdAt: keyRow.createdAt || null,
          expiresAt: keyRow.expiresAt || null,
          limitKind: keyRow.limitKind || "tokens",
          tokenLimit: Number(keyRow.tokenLimit) || 0,
          usedTokens: Number(keyRow.usedTokens) || 0,
          requestLimit: Number(keyRow.requestLimit) || 0,
          usedRequests: Number(keyRow.usedRequests) || 0,
          dailyCostLimit: Number(keyRow.dailyCostLimit) || 0,
          spentToday: Math.round(spentToday * 1_000_000) / 1_000_000,
          resetInterval: keyRow.resetInterval || "never",
          lastResetAt: keyRow.lastResetAt || null,
          rpmLimit: Number(keyRow.rpmLimit) || 0,
          tpmLimit: Number(keyRow.tpmLimit) || 0,
          isWildcardModels: isWildcard,
          allowedModelsCount,
        },
        summary: {
          requests,
          ok,
          errors,
          cancelled,
          successRate: denom > 0 ? Math.round((ok / denom) * 10000) / 100 : null,
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          cost: Math.round(cost * 1_000_000) / 1_000_000,
          lastUsedAt: lastUsedAt || recent[0]?.timestamp || null,
        },
        timeline: timeline.map((b) => ({
          ...b,
          cost: Math.round(b.cost * 1_000_000) / 1_000_000,
        })),
        models,
        recent,
      },
      { headers: CORS_HEADERS }
    );
  } catch (err) {
    console.error("[public/usage] error:", err?.message || err);
    return NextResponse.json(
      { error: { code: "server_error", message: "Failed to load API key usage." } },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
