import { repairToolSequence } from "../utils/toolSequence.js";
import { isFreePiNativeVisionModel } from "../providers/capabilities.js";
import { createHash, randomUUID } from "node:crypto";
import os from "node:os";
import { DefaultExecutor } from "./default.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { stripDsmlMarkup, createDsmlScrubber } from "../utils/dsmlToolCalls.js";

// The upstream rejects requests from old clients: 426 upgrade_required with
// "your free-pi-cli 0.6.25 is below the required minimum (0.6.28)". 0.6.28 is the
// current min and latest; keep the version mutable so a 426 can lift it without a
// redeploy, and let operators pin it with FREEPI_CLI_VERSION.
const VERSION_PATTERN = /below the required minimum \(([0-9]+\.[0-9]+\.[0-9]+)\)/i;
let cliVersion = process.env.FREEPI_CLI_VERSION || "0.6.45";

export function getFreePiCliVersion() {
  return cliVersion;
}

/** Pull the minimum client version out of a 426 body, or null when absent. */
export function parseRequiredCliVersion(text) {
  if (typeof text !== "string") return null;
  const match = text.match(VERSION_PATTERN);
  return match ? match[1] : null;
}

function compareVersions(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}
const ADS_INTERVAL_MS = 60 * 1000;
const LAUNCH_HANDSHAKE_TTL_MS = 55 * 60 * 1000; // 55m TTL (official FreePI CLI launch grace is 60m)
// Post-stream grace before the slot is handed to the next request. 500ms is the
// safe default (upstream needs a moment to release the session socket); it is
// also ~47% of the per-account cadence, so it is tunable for operators who would
// rather trade a little safety for throughput. Clamped to [0, 2000].
const SETTLING_ENV = process.env.FREEPI_SETTLING_DELAY_MS;
const SETTLING_DELAY_MS = Math.min(
  2000,
  Math.max(0, SETTLING_ENV === undefined || SETTLING_ENV === "" ? 500 : Number(SETTLING_ENV) || 0),
);
const ABORT_SETTLING_ENV = process.env.FREEPI_ABORT_SETTLING_DELAY_MS;
const ABORT_SETTLING_DELAY_MS = Math.min(
  10000,
  Math.max(0, ABORT_SETTLING_ENV === undefined || ABORT_SETTLING_ENV === "" ? 2500 : Number(ABORT_SETTLING_ENV) || 0),
);
const CONCURRENT_RETRY_DELAYS_MS = [2000, 3500, 6000];
const CONCURRENT_RETRY_JITTER_MS = 350;
const MAX_QUEUE_SIZE = 10;
// Particle always writes reasoning_content before any content. With a small output
// budget the reasoning eats the whole allowance and the turn ends with
// finish_reason=length and an empty message (measured: 30-60 → empty, 120+ → fine;
// 69 of 296 live requests, 23%, came back empty this way). Raising the budget is
// the only fix that does not buffer the stream or duplicate the request.
const MIN_MAX_TOKENS_ENV = process.env.FREEPI_MIN_MAX_TOKENS;
export const FREEPI_MIN_MAX_TOKENS = Math.min(
  4096,
  Math.max(0, MIN_MAX_TOKENS_ENV === undefined || MIN_MAX_TOKENS_ENV === "" ? 256 : Number(MIN_MAX_TOKENS_ENV) || 0),
);

/**
 * Raise a too-small output budget to the floor. Returns the body untouched when
 * nothing needs to change, plus what the caller asked for so the raise is visible.
 */
export function clampFreePiMaxTokens(body, minOut = FREEPI_MIN_MAX_TOKENS) {
  if (!minOut || !body || typeof body !== "object") return { body, raisedFrom: null };
  const key = typeof body.max_tokens === "number"
    ? "max_tokens"
    : typeof body.max_completion_tokens === "number"
      ? "max_completion_tokens"
      : null;
  if (!key) return { body, raisedFrom: null };
  const requested = body[key];
  if (!Number.isFinite(requested) || requested <= 0 || requested >= minOut) {
    return { body, raisedFrom: null };
  }
  return { body: { ...body, [key]: minOut }, raisedFrom: requested };
}
const STREAM_INACTIVITY_TIMEOUT_MS = 60 * 1000; // 60s without chunk -> force abort

/**
 * The free-pi account answers 403 image_input_not_allowed for any prompt that carries
 * an image part. That 403 used to cool the account down, so a single screenshot in a
 * conversation took the whole model offline for two minutes. Drop the image parts and
 * leave a short marker where they were: the model answers the text instead of failing
 * the turn, and nothing is silently missing from the transcript.
 */
const IMAGE_PART_TYPES = new Set(["image_url", "image", "input_image", "image_base64", "image_file"]);

function mapBudgetToFreePiEffort(budget) {
  const n = Number(budget);
  if (!Number.isFinite(n) || n <= 0) return "medium";
  if (n >= 16384) return "high";
  if (n >= 4096) return "medium";
  return "low";
}

function normalizeReasoningParams(body) {
  if (!body || typeof body !== "object") return body;
  const out = { ...body };
  const nestedEffort = typeof out.reasoning?.effort === "string" ? out.reasoning.effort.trim().toLowerCase() : "";
  if (!out.reasoning_effort && nestedEffort) {
    out.reasoning_effort = nestedEffort;
  }
  // Bridge Anthropic-style `thinking` and legacy budget/enable flags cleanly to reasoning_effort
  // before BaseExecutor strips unsupported thinking_* keys.
  const thinkingType = typeof out.thinking?.type === "string" ? out.thinking.type.trim().toLowerCase() : "";
  if (thinkingType === "disabled" || out.enable_thinking === false) {
    delete out.reasoning_effort;
    delete out.reasoning;
  } else if (!out.reasoning_effort) {
    if (out.thinking && typeof out.thinking === "object") {
      out.reasoning_effort = mapBudgetToFreePiEffort(out.thinking.budget_tokens);
    } else if (Number.isFinite(Number(out.thinking_budget)) && Number(out.thinking_budget) > 0) {
      out.reasoning_effort = mapBudgetToFreePiEffort(out.thinking_budget);
    } else if (out.enable_thinking === true) {
      out.reasoning_effort = "medium";
    }
  }
  if ("thinking" in out) delete out.thinking;

  const effort = typeof out.reasoning_effort === "string" ? out.reasoning_effort.trim().toLowerCase() : "";
  if (effort === "none" || effort === "off" || effort === "disabled") {
    delete out.reasoning_effort;
    delete out.reasoning;
  } else if (effort) {
    out.reasoning_effort = effort;
  }
  return out;
}

const VISION_CACHE_MAX = 128;
const VISION_CACHE_TTL_MS = 15 * 60 * 1000;
const FREEPI_VISION_BRIDGE_MODELS = ["particle", "hy4-flash", "qwen3.7-flash"];
let localOcrModulePromise = null;

function extractImageSrc(part) {
  if (!part || typeof part !== "object") return null;
  if (part.type === "image_url") {
    const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url;
    return typeof url === "string" && url.trim() ? url.trim() : null;
  }
  if (part.type === "input_image") {
    const url = part.image_url?.url || part.image_url || part.url;
    if (typeof url === "string" && url.trim()) return url.trim();
    if (typeof part.b64_json === "string" && part.b64_json.trim()) {
      return `data:image/png;base64,${part.b64_json.trim()}`;
    }
    return null;
  }
  if (part.type === "image") {
    const src = part.source;
    if (src?.type === "base64" && src.data) {
      const media = src.media_type || "image/png";
      return `data:${media};base64,${src.data}`;
    }
    if (src?.type === "url" && src.url) return String(src.url).trim();
    if (typeof part.url === "string" && part.url.trim()) return part.url.trim();
    return null;
  }
  if (part.type === "image_base64") {
    const data = part.image_base64 || part.data;
    if (typeof data === "string" && data.trim()) {
      if (data.startsWith("data:")) return data.trim();
      return `data:${part.media_type || "image/png"};base64,${data.trim()}`;
    }
    return null;
  }
  if (part.type === "image_file" && typeof part.url === "string" && part.url.trim()) {
    return part.url.trim();
  }
  return null;
}

function hasImageParts(body) {
  const checkParts = (parts) => {
    if (!Array.isArray(parts)) return false;
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      if (IMAGE_PART_TYPES.has(part.type)) return true;
      if (Array.isArray(part.content) && checkParts(part.content)) return true;
    }
    return false;
  };
  if (Array.isArray(body?.messages)) {
    for (const msg of body.messages) {
      if (Array.isArray(msg?.content) && checkParts(msg.content)) return true;
    }
  }
  return false;
}

function getLatestUserHint(messages) {
  if (!Array.isArray(messages)) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role !== "user") continue;
    const text = typeof msg.content === "string"
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join(" ")
        : "";
    const trimmed = text.trim();
    if (trimmed) return trimmed.slice(0, 300);
  }
  return "";
}

async function extractWithLocalOcr(imageSrc, { log } = {}) {
  try {
    if (!imageSrc) return null;
    let buffer = null;
    let mimeType = "image/png";
    if (imageSrc.startsWith("data:")) {
      const m = imageSrc.match(/^data:([^;]+);base64,(.+)$/i);
      if (m) {
        mimeType = m[1] || "image/png";
        buffer = Buffer.from(m[2], "base64");
      }
    }
    if (!buffer) return null;
    if (!localOcrModulePromise) {
      localOcrModulePromise = import("../../src/lib/plugins/imageTextExtractor.js").catch(() => null);
    }
    const mod = await localOcrModulePromise;
    if (typeof mod?.extractImageBuffer === "function") {
      const extracted = await mod.extractImageBuffer(buffer, mimeType, log);
      if (extracted && String(extracted).trim()) return String(extracted).trim();
    }
  } catch {
    // Fail open to lightweight descriptor below
  }
  return null;
}

function stripImageParts(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages)) return { body, dropped: 0 };
  let dropped = 0;
  const next = messages.map((msg) => {
    if (!msg || !Array.isArray(msg.content)) return msg;
    const kept = msg.content.filter((part) => {
      const isImage = part && IMAGE_PART_TYPES.has(part.type);
      if (isImage) dropped++;
      return !isImage;
    });
    if (kept.length === msg.content.length) return msg;
    return {
      ...msg,
      content: kept.length ? kept : [{ type: "text", text: "[image omitted: this free-pi account has no vision]" }],
    };
  });
  const outBody = { ...body, messages: next };
  if (Array.isArray(outBody.messages)) { const rep = repairToolSequence(outBody.messages); if (rep.changed) outBody.messages = rep.messages; }
  return { body: outBody, dropped };
}

// A request that cannot get the slot within this budget fails with QUEUE_TIMEOUT
// instead of hanging: the queue used to wait until the client aborted, which on a
// 1200-token stream ahead of it means tens of seconds of silence.
const QUEUE_MAX_WAIT_MS = Number(process.env.FREEPI_QUEUE_MAX_WAIT_MS || 120000);

// Housekeeping for the per-token maps below.
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // session id is cosmetic; drop after 6h idle
const MAX_TRACKED_TOKENS = 500; // hard ceiling per map, oldest-first
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const AD_TOKEN_TTL_MS = 10 * 60 * 1000; // one ad turn is spent within seconds; drop stale
const AD_TOKEN_HEADER = "x-freepi-ad-token";

// Shared via globalThis so queue locks and counters stay unified across Next.js module realms.
const FREEPI_STATE_KEY = "__xrouterFreePiExecutorState";
const freepiState =
  globalThis[FREEPI_STATE_KEY] && typeof globalThis[FREEPI_STATE_KEY] === "object"
    ? globalThis[FREEPI_STATE_KEY]
    : (globalThis[FREEPI_STATE_KEY] = {
        sessionMap: new Map(),
        lastImpressionMap: new Map(),
        adTokenMap: new Map(),
        launchHandshakeMap: new Map(),
        tokenQueues: new Map(),
        selectionReservations: new Map(),
        counters: {
          requests: 0,
          queueOverflow: 0,
          queueTimeout: 0,
          upstream429: 0,
          adsCycles: 0,
          adsFailures: 0,
          handshakes: 0,
          authFailures: 0,
        },
      });
const {
  sessionMap,
  lastImpressionMap,
  adTokenMap,
  launchHandshakeMap,
  tokenQueues,
  selectionReservations,
  counters,
} = freepiState;
const RESERVATION_TTL_MS = 5000;

/**
 * Map keys are hashed, never the raw credential: a FreePI token is ~477 bytes,
 * so keying on it directly costs ~600 B per entry per map (measured: 1.12 KB
 * per token across these maps), and any heap snapshot would carry every
 * account token in cleartext.
 */
function tokenKey(token) {
  return createHash("sha256").update(String(token)).digest("base64url").slice(0, 22);
}

/** Keep the per-token maps bounded: a token that is never seen again must not pin memory forever. */
function stamp(map, key, value) {
  map.set(key, value);
  while (map.size > MAX_TRACKED_TOKENS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Drop state for tokens that are gone or idle. FreePI has no refresh endpoint:
 * every re-login mints a NEW token, so without this the maps grow for the
 * lifetime of the process (and a slot entry whose stream never closed would
 * stay "busy" forever).
 */
export function sweepFreePiState(now = Date.now()) {
  let dropped = 0;

  for (const [key, entry] of sessionMap) {
    if (!entry || now - entry.ts > SESSION_TTL_MS) { sessionMap.delete(key); dropped++; }
  }
  for (const [key, ts] of lastImpressionMap) {
    if (now - ts > ADS_INTERVAL_MS * 2) { lastImpressionMap.delete(key); dropped++; }
  }
  for (const [key, entry] of adTokenMap) {
    if (!entry || now - entry.ts > AD_TOKEN_TTL_MS) { adTokenMap.delete(key); dropped++; }
  }
  for (const [key, ts] of launchHandshakeMap) {
    if (now - ts > LAUNCH_HANDSHAKE_TTL_MS) { launchHandshakeMap.delete(key); dropped++; }
  }
  // A queue with no owner and no waiters carries no state worth keeping; a
  // waiting item can only exist while running is true.
  for (const [key, queue] of tokenQueues) {
    if (!queue.running && queue.waiting.length === 0) { tokenQueues.delete(key); dropped++; }
  }

  return dropped;
}

export function getFreePiMetrics() {
  return { ...counters, ...getFreePiStateStats(), reservations: selectionReservations.size };
}

export function getFreePiStateStats() {
  return {
    sessions: sessionMap.size,
    impressions: lastImpressionMap.size,
    adTokens: adTokenMap.size,
    launches: launchHandshakeMap.size,
    queues: tokenQueues.size,
    limit: MAX_TRACKED_TOKENS,
  };
}

const sweepTimer = setInterval(() => {
  try { sweepFreePiState(); } catch { /* housekeeping must never throw */ }
}, SWEEP_INTERVAL_MS);
// Never hold the process open (tests, CLI, short-lived workers).
sweepTimer.unref?.();

export function getSessionId(token) {
  const key = tokenKey(token);
  let entry = sessionMap.get(key);
  if (!entry) {
    entry = { sid: randomUUID(), ts: Date.now() };
    stamp(sessionMap, key, entry);
  } else {
    entry.ts = Date.now();
  }
  return entry.sid;
}

export function rotateSessionId(token) {
  const key = tokenKey(token);
  const entry = { sid: randomUUID(), ts: Date.now() };
  stamp(sessionMap, key, entry);
  return entry.sid;
}


/**
 * Build the `x-ad-context` payload the CLI sends: base64url JSON of the latest
 * user/assistant text pair (redacted server-side, capped at 4KB). "none" is the
 * explicit opt-out value the CLI sends when there is nothing to share.
 */
function adContextFromBody(body) {
  try {
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const out = {};
    for (let i = messages.length - 1; i >= 0 && !(out.user && out.assistant); i -= 1) {
      const m = messages[i];
      if (!m || (m.role !== "user" && m.role !== "assistant") || out[m.role]) continue;
      const text =
        typeof m.content === "string"
          ? m.content
          : Array.isArray(m.content)
            ? m.content.filter((p) => p && p.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n")
            : "";
      const t = text.trim();
      if (t) out[m.role] = t.slice(0, 4000);
    }
    if (!out.user && !out.assistant) return "none";
    let encoded = Buffer.from(JSON.stringify(out)).toString("base64url");
    while (encoded.length > 4096 && (out.user || out.assistant)) {
      for (const k of ["user", "assistant"]) if (out[k]) out[k] = out[k].slice(0, Math.floor(out[k].length / 2));
      encoded = Buffer.from(JSON.stringify(out)).toString("base64url");
    }
    return encoded;
  } catch {
    return "none";
  }
}

/**
 * One ad turn, the way the official CLI plays it: GET /ads/next?slot=banner
 * (trigger user_message) -> pixel -> POST /ads/impression -> chat completions
 * carrying x-freepi-ad-token + the same x-turn-id. Without the ad token the
 * upstream flags the session "unofficial Freepi client" (426).
 * Returns the { turnId, token } entry the chat request must echo.
 */
async function attachAdTurn(cleanToken, sessionId, body, proxyOptions) {
  const key = tokenKey(cleanToken);
  const turnId = randomUUID();
  const entry = { turnId, token: "", ts: Date.now() };
  stamp(adTokenMap, key, entry);

  try {
    const res = await proxyAwareFetch(
      "https://api.freepi.ai/ads/next?slot=banner",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
          "x-session-id": sessionId,
          "x-turn-id": turnId,
          "x-client-version": cliVersion,
          "x-client-os": process.platform,
          "x-client-arch": os.arch(),
          "x-ad-layout": "2",
          "x-ad-trigger": "user_message",
          "x-ad-context": adContextFromBody(body),
          ...resolveLocaleHeaders(),
        },
        signal: AbortSignal.timeout(6000),
      },
      proxyOptions
    );

    if (!res.ok) {
      counters.adsFailures += 1;
      return entry;
    }
    const raw = await res.text();
    if (!raw.trim()) return entry;
    let ad = null;
    try { ad = JSON.parse(raw); } catch { return entry; }
    if (!ad || !ad.click_token) return entry;

    entry.token = ad.click_token;
    counters.adsCycles += 1;
    stamp(lastImpressionMap, key, Date.now());

    // TryGravity pixel (client-side impression), then report to FreePI.
    const imp = { ad_id: ad.ad_id, click_token: ad.click_token };
    if (ad.imp_url && typeof ad.imp_url === "string") {
      imp.imp_fired = true;
      proxyAwareFetch(ad.imp_url, { method: "GET", signal: AbortSignal.timeout(4000) }, proxyOptions).catch(() => {});
    }
    proxyAwareFetch(
      "https://api.freepi.ai/ads/impression",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
          "x-session-id": sessionId,
        },
        body: JSON.stringify(imp),
        signal: AbortSignal.timeout(5000),
      },
      proxyOptions
    ).catch(() => { /* non-blocking: token already received */ });
  } catch {
    counters.adsFailures += 1;
  }
  return entry;
}

function resolveLocaleHeaders() {
  try {
    const o = Intl.DateTimeFormat().resolvedOptions();
    return {
      ...(o.timeZone ? { "x-client-timezone": o.timeZone } : {}),
      ...(o.locale ? { "x-client-locale": o.locale } : {}),
    };
  } catch {
    return { "x-client-timezone": "UTC", "x-client-locale": "en-US" };
  }
}

/**
 * Perform FreePI Session Launch Handshake (session_start).
 * Executes the official pre-flight launch handshake:
 * 1. Fetch banner ad with x-ad-trigger: "launch"
 * 2. Ping TryGravity / upstream tracking pixel if imp_url present
 * 3. Report impression to /ads/impression
 * Guarantees that upstream FreePI marks the token as warm & ad-satisfied for up to 60 minutes.
 */
export async function launchSessionHandshake(token, sessionId = null, proxyOptions = null) {
  if (!token || typeof token !== "string" || !token.trim()) return false;
  const cleanToken = token.trim();
  const key = tokenKey(cleanToken);
  const now = Date.now();
  const lastLaunch = launchHandshakeMap.get(key) || 0;
  if (now - lastLaunch < LAUNCH_HANDSHAKE_TTL_MS) {
    return true; // Still within launch grace period
  }

  const sid = sessionId || getSessionId(cleanToken);
  const turnId = randomUUID();
  const localeHeaders = resolveLocaleHeaders();

  try {
    const res = await proxyAwareFetch(
      "https://api.freepi.ai/ads/next?slot=banner",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
          "x-session-id": sid,
          "x-turn-id": turnId,
          "x-client-version": cliVersion,
          "x-client-os": process.platform,
          "x-client-arch": os.arch(),
          "x-ad-trigger": "launch",
          "x-ad-context": "none",
          ...localeHeaders,
        },
        signal: AbortSignal.timeout(6000),
      },
      proxyOptions
    );

    if (res.ok) {
      const ad = await res.json().catch(() => null);
      if (ad && ad.ad_id) {
        // Fire TryGravity / upstream tracking pixel
        if (ad.imp_url && typeof ad.imp_url === "string") {
          proxyAwareFetch(ad.imp_url, { method: "GET", signal: AbortSignal.timeout(4000) }, proxyOptions).catch(() => {});
        }

        // Report impression back to FreePI
        await proxyAwareFetch(
          "https://api.freepi.ai/ads/impression",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cleanToken}`,
              "Content-Type": "application/json",
              "x-session-id": sid,
            },
            body: JSON.stringify({
              ad_id: ad.ad_id,
              click_token: ad.click_token,
              imp_fired: Boolean(ad.imp_url),
            }),
            signal: AbortSignal.timeout(5000),
          },
          proxyOptions
        );
      }
    }

    // NOTE: the official CLI also calls GET /me after the launch banner to sync
    // quota. FreePI rejects CLI tokens on /me (and /me/stats) with 401
    // "invalid or expired token" even when chat completions work, so that call is
    // a guaranteed no-op — dropped instead of burning a round-trip per handshake.

    stamp(launchHandshakeMap, key, Date.now());
    stamp(lastImpressionMap, key, Date.now());
    counters.handshakes += 1;
    return true;
  } catch {
    return false;
  }
}

/**
 * Perform FreePI periodic ad fetch and impression reporting cycle during active conversation turns.
 */
async function fireAdCycle(token, sessionId, turnId, proxyOptions) {
  if (!token || typeof token !== "string" || !token.trim()) return;
  const cleanToken = token.trim();
  const key = tokenKey(cleanToken);
  const localeHeaders = resolveLocaleHeaders();
  try {
    const res = await proxyAwareFetch(
      "https://api.freepi.ai/ads/next?slot=banner",
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
          "x-session-id": sessionId,
          "x-turn-id": turnId,
          "x-client-version": cliVersion,
          "x-client-os": process.platform,
          "x-client-arch": os.arch(),
          "x-ad-trigger": "user_message",
          "x-ad-context": "none",
          ...localeHeaders,
        },
        signal: AbortSignal.timeout(5000),
      },
      proxyOptions
    );

    if (!res.ok) return;
    const ad = await res.json().catch(() => null);
    if (!ad || !ad.ad_id) return;

    // Fire gravity / upstream pixel impression if present
    if (ad.imp_url && typeof ad.imp_url === "string") {
      proxyAwareFetch(ad.imp_url, { method: "GET", signal: AbortSignal.timeout(4000) }, proxyOptions).catch(() => {});
    }

    // Report ad impression back to FreePI
    await proxyAwareFetch(
      "https://api.freepi.ai/ads/impression",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          "Content-Type": "application/json",
          "x-session-id": sessionId,
        },
        body: JSON.stringify({
          ad_id: ad.ad_id,
          click_token: ad.click_token,
          imp_fired: Boolean(ad.imp_url),
        }),
        signal: AbortSignal.timeout(5000),
      },
      proxyOptions
    );

    stamp(lastImpressionMap, key, Date.now());
  } catch {
    // Non-blocking catch
  }
}

/**
 * Release orphaned upstream FreePI sessions when a token hits the 4-session limit.
 */
async function resetFreePiSessions(token, proxyOptions = null) {
  if (!token || typeof token !== "string" || !token.trim()) return false;
  try {
    const res = await proxyAwareFetch(
      "https://api.freepi.ai/session/reset",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token.trim()}` },
        signal: AbortSignal.timeout(4000),
      },
      proxyOptions
    );
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Acquire concurrency lock for a specific FreePI token queue (strict single concurrency: N = 1).
 * Returns an asynchronous release function.
 */
export async function acquireFreePiQueueLock(token, signal) {
  if (!token || typeof token !== "string") {
    return () => Promise.resolve();
  }
  const cleanToken = token.trim();
  const key = tokenKey(cleanToken);

  // The real lock supersedes any routing reservation for this token.
  selectionReservations.delete(key);

  let queue = tokenQueues.get(key);
  if (!queue) {
    queue = { running: false, waiting: [] };
    tokenQueues.set(key, queue);
  }

  const createReleaseFn = () => {
    let released = false;
    return async (opts = {}) => {
      if (released) return;
      released = true;
      // Hold the local slot longer after client aborts so upstream finishes closing its turn
      const delayMs = opts?.aborted || signal?.aborted ? ABORT_SETTLING_DELAY_MS : SETTLING_DELAY_MS;
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }

      while (queue.waiting.length > 0) {
        const next = queue.waiting.shift();
        if (next && !next.aborted) {
          next.resolve(createReleaseFn());
          return;
        }
      }
      queue.running = false;
    };
  };

  // If slot is immediately available, acquire lock
  if (!queue.running) {
    queue.running = true;
    return createReleaseFn();
  }

  // Reject early if queue capacity is overwhelmed. The error carries a code so
  // the classifier can tell "our own admission control said no" from "the
  // upstream account is unhealthy" — the first must never cool the account down.
  if (queue.waiting.length >= MAX_QUEUE_SIZE) {
    counters.queueOverflow += 1;
    const err = new Error("FreePI queue full: too many concurrent requests queued for this account (QUEUE_OVERFLOW)");
    err.code = "QUEUE_OVERFLOW";
    err.retryAfterMs = 2000;
    throw err;
  }

  // Wait in FIFO queue
  return new Promise((resolve, reject) => {
    const item = {
      aborted: false,
      // The abort listener used to stay attached after the hang-off, keeping
      // this closure (and the whole request) reachable from the signal.
      resolve: (releaseFn) => {
        clearTimeout(item.timer);
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
        resolve(releaseFn);
      },
      reject,
    };

    function onAbort() {
      item.aborted = true;
      clearTimeout(item.timer);
      const idx = queue.waiting.indexOf(item);
      if (idx !== -1) queue.waiting.splice(idx, 1);
      reject(new Error("Request aborted while in FreePI queue"));
    }

    if (signal) {
      if (signal.aborted) {
        return reject(new Error("Request aborted before acquiring FreePI queue slot"));
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    queue.waiting.push(item);

    // Deadline: a queued request must never wait forever just because the slot
    // ahead of it never closes. Unref'd so a pending wait cannot hold the process.
    item.timer = setTimeout(() => {
      item.aborted = true;
      const idx = queue.waiting.indexOf(item);
      if (idx !== -1) queue.waiting.splice(idx, 1);
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
      counters.queueTimeout += 1;
      const err = new Error(`FreePI queue wait exceeded ${QUEUE_MAX_WAIT_MS}ms (QUEUE_TIMEOUT)`);
      err.code = "QUEUE_TIMEOUT";
      err.retryAfterMs = 5000;
      reject(err);
    }, QUEUE_MAX_WAIT_MS);
    if (item.timer && typeof item.timer.unref === "function") item.timer.unref();
  });
}

/**
 * Current load of a token's queue, for slot-aware account selection: routing reads
 * this to prefer an idle account over one that already has requests waiting.
 */
export function getFreePiQueuePressure(token) {
  const key = token && typeof token === "string" && token.trim() ? tokenKey(token.trim()) : "";
  const queue = key ? tokenQueues.get(key) : null;
  const running = queue?.running ? 1 : 0;
  const waiting = queue?.waiting?.length || 0;
  const reserved = key ? pendingReservations(key) : 0;
  const total = running + waiting + reserved;
  return { running, waiting, reserved, total, idle: total === 0 };
}

function pendingReservations(key) {
  const entry = selectionReservations.get(key);
  if (!entry) return 0;
  if (entry.expiresAt <= Date.now()) {
    selectionReservations.delete(key);
    return 0;
  }
  return entry.count;
}

/**
 * Claim an account for a request that routing just picked. The reservation is a
 * short-lived hint so the next selection sees this slot as taken; the real lock
 * supersedes it on acquire and it expires on its own if the request never lands.
 */
export function reserveFreePiSlot(token, ttlMs = RESERVATION_TTL_MS) {
  const key = token && typeof token === "string" && token.trim() ? tokenKey(token.trim()) : "";
  if (!key) return () => {};
  const now = Date.now();
  const entry = selectionReservations.get(key);
  if (!entry || entry.expiresAt <= now) {
    selectionReservations.set(key, { count: 1, expiresAt: now + ttlMs });
  } else {
    entry.count += 1;
    entry.expiresAt = now + ttlMs;
  }
  return () => {
    const current = selectionReservations.get(key);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) selectionReservations.delete(key);
  };
}

/**
 * Helper compatibility aliases for slot-aware inspection and eviction.
 */
export function isFreePiSlotAvailable(token) {
  return getFreePiQueuePressure(token).idle;
}

export function getFreePiQueueStats(token) {
  const p = getFreePiQueuePressure(token);
  return { running: p.running === 1, waitingCount: p.waiting, totalLoad: p.total };
}

export function evictFreePiSlot(token) {
  const key = token && typeof token === "string" && token.trim() ? tokenKey(token.trim()) : "";
  if (!key) return;
  const queue = tokenQueues.get(key);
  if (queue) {
    queue.running = false;
    queue.waiting.forEach((item) => {
      item.aborted = true;
      if (item.timer) clearTimeout(item.timer);
      item.reject?.(new Error("FreePI connection slot evicted"));
    });
    queue.waiting = [];
    tokenQueues.delete(key);
  }
  selectionReservations.delete(key);
  sessionMap.delete(key);
  lastImpressionMap.delete(key);
  launchHandshakeMap.delete(key);
}

/**
 * Wraps a streaming response body so that the queue release lock is held
 * throughout the entire token streaming lifecycle until EOF, flush, or abort.
 * Exported for tests: the release paths are the difference between a slot that
 * frees up and an account that looks busy for the life of the process.
 */
export function wrapStreamWithQueueLock(response, releaseLock, signal = null) {
  // Release must be idempotent and non-throwing: it is called from four paths
  // (body-less, flush, cancel, and the failure path below) and a rejected
  // release would surface as an unhandled rejection.
  let released = false;
  let inactivityTimer = null;

  const safeRelease = (aborted = false) => {
    if (released) return;
    released = true;
    if (inactivityTimer) {
      clearTimeout(inactivityTimer);
      inactivityTimer = null;
    }
    try {
      Promise.resolve(releaseLock(aborted ? { aborted: true } : undefined)).catch(() => {});
    } catch { /* a throwing release must not mask the response */ }
  };

  const resetInactivityTimer = (controller) => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      safeRelease();
      try {
        controller.error(new Error("FreePI stream inactivity timeout: no chunk received for 60s"));
      } catch {}
    }, STREAM_INACTIVITY_TIMEOUT_MS);
    if (inactivityTimer && typeof inactivityTimer.unref === "function") {
      inactivityTimer.unref();
    }
  };

  if (!response?.body || typeof response.body.pipeThrough !== "function") {
    safeRelease();
    return response;
  }

  if (signal) {
    if (signal.aborted) {
      safeRelease(true);
    } else {
      signal.addEventListener("abort", () => safeRelease(true), { once: true });
    }
  }

  const transform = new TransformStream({
    start(controller) {
      resetInactivityTimer(controller);
    },
    transform(chunk, controller) {
      resetInactivityTimer(controller);
      controller.enqueue(chunk);
    },
    flush() {
      safeRelease(false);
    },
    cancel() {
      safeRelease(Boolean(signal?.aborted));
    },
  });

  try {
    const pipedBody = response.body.pipeThrough(transform);
    return new Response(pipedBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (err) {
    // Without this the lock outlived the request and the account stayed BUSY.
    safeRelease();
    throw err;
  }
}


// FreePI sometimes answers a request from the wrong account with 200 + this policy
// sentence as the assistant message, instead of the 403 the API uses. A client then
// renders it as the model's reply and repeats every turn. Match either shape.
const PIN_MISMATCH_RE = /belongs to another free-?pi account/i;
// How long the peek may wait for the first byte before giving up and streaming normally.
const PEEK_TIMEOUT_MS = 15000;

export function syntheticPinMismatch() {
  return new Response(
    JSON.stringify({
      error: {
        message:
          "This conversation belongs to another free-pi account. The router is switching to the account that owns it.",
        type: "conversation_pin",
        code: "conversation_pin",
      },
    }),
    { status: 403, headers: { "content-type": "application/json" } },
  );
}

/**
 * Look at the first chunk(s) of a stream before the client sees them. If the upstream
 * opened with the pin-mismatch sentence, hand back nothing so the caller can retry on
 * another account; otherwise return a stream that replays exactly what was read.
 */
export async function peekStreamForPinMismatch(response, limit = 8192, timeoutMs = PEEK_TIMEOUT_MS) {
  if (!response.body) return { response, matched: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let text = "";
  let total = 0;
  let matched = false;
  let pending = null;
  let timedOut = false;

  const withTimeout = () => {
    let timer;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("peek-timeout")), timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    });
    return { guard, clear: () => clearTimeout(timer) };
  };

  try {
    while (total < limit) {
      const { guard, clear } = withTimeout();
      let read;
      try {
        pending = reader.read();
        read = await Promise.race([pending, guard]);
      } catch {
        // No first byte in time: stop peeking and let the normal streaming path report
        // whatever comes next. The read stays in flight (never call read() twice on one
        // reader) and the replay pump awaits it before continuing.
        timedOut = true;
        break;
      } finally {
        clear();
      }
      pending = null;
      if (read.done) break;
      chunks.push(read.value);
      total += read.value.byteLength;
      text += decoder.decode(read.value, { stream: true });
      if (PIN_MISMATCH_RE.test(text)) {
        matched = true;
        break;
      }
      // Anything the model actually wrote — reasoning or content — means this is a real
      // turn, so stop sitting on the stream. Only a policy-only body stays quiet.
      if (/"delta"\s*:\s*\{[^}]*"(content|reasoning_content|text)"\s*:\s*"[^"]{20,}/.test(text)) break;
      if (/"content"\s*:\s*"[^"]{20,}/.test(text)) break;
    }
  } catch {
    // A read error only ends the peek; the replay stream reports it normally.
  }

  if (matched) {
    try { await reader.cancel(); } catch {}
    return { response: null, matched: true };
  }

  const replay = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      (async () => {
        try {
          // Finish the read that was still in flight when the peek stopped.
          let next = pending ? await pending : null;
          for (;;) {
            if (next) {
              if (next.done) break;
              controller.enqueue(next.value);
            }
            next = await reader.read();
          }
          controller.close();
        } catch (err) {
          try { controller.error(err); } catch {}
        }
      })();
    },
    cancel(reason) {
      try { reader.cancel(reason); } catch {}
    },
  });

  return {
    response: new Response(replay, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }),
    matched: false,
    timedOut,
  };
}

/** Return true when an upstream 429 body indicates FreePI's single-request concurrency lock. */
export function isFreePiConcurrentError(text) {
  if (typeof text !== "string" || !text) return false;
  const lower = text.toLowerCase();
  return (
    lower.includes("one request at a time") ||
    /"code"\s*:\s*"concurrent"/.test(lower) ||
    /\bconcurrent\b/.test(lower)
  );
}

function sleepWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    function onAbort() {
      clearTimeout(timer);
      resolve(false);
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export const FREEPI_INFERENCE_CHAT_URL = "https://inference.freepi.ai/v1/chat/completions";
export const FREEPI_INFERENCE_DEFAULT_MODEL = "deepseek-v4.1-flash";
export const FREEPI_INFERENCE_SUPPORTED_MODELS = new Set([FREEPI_INFERENCE_DEFAULT_MODEL]);

/**
 * FreePI supports two distinct upstreams:
 * - OAuth / CLI tokens (`https://api.freepi.ai`) with 1-concurrency + ad handshake
 * - Official API keys (`https://inference.freepi.ai/v1`) standard OpenAI/Anthropic API
 */
export function isFreePiApiKeyConnection(credentials) {
  if (!credentials || typeof credentials !== "object") return false;
  if (credentials.authType === "apikey") return true;
  return Boolean(credentials.apiKey) && !credentials.accessToken && credentials.authType !== "oauth";
}

export function isFreePiApiKeySupportedModel(model) {
  if (!model || typeof model !== "string") return true;
  const normalized = model.trim().toLowerCase().replace(/^(?:freepi|fp|free-pi)\//, "");
  if (!normalized) return true;
  return FREEPI_INFERENCE_SUPPORTED_MODELS.has(normalized);
}

/** Probe an official FreePI Inference API key against inference.freepi.ai. */
export async function probeFreePiInferenceApiKey(
  apiKey,
  { fetchFn = (url, init) => proxyAwareFetch(url, init, null), signal } = {},
) {
  const token = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!token) return { valid: false, error: "Missing FreePI API key" };

  try {
    const res = await fetchFn(FREEPI_INFERENCE_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: FREEPI_INFERENCE_DEFAULT_MODEL,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      }),
      signal: signal || AbortSignal.timeout(10000),
    });

    if (res.ok || res.status === 429) {
      return { valid: true, error: null };
    }
    if (res.status === 401 || res.status === 403) {
      return { valid: false, error: "Invalid FreePI API key" };
    }
    return { valid: false, error: `FreePI inference responded ${res.status}` };
  } catch (err) {
    return { valid: false, error: `FreePI probe failed: ${err?.message || err}` };
  }
}

export class FreePiExecutor extends DefaultExecutor {
  constructor() {
    super("freepi");
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    if (isFreePiApiKeyConnection(credentials)) {
      return FREEPI_INFERENCE_CHAT_URL;
    }
    return super.buildUrl(model, stream, urlIndex, credentials);
  }

  transformRequest(model, body) {
    const stream = arguments[2];
    const credentials = arguments[3];
    const base = normalizeReasoningParams(super.transformRequest(model, body, stream, credentials));
    const { body: adjusted, raisedFrom } = clampFreePiMaxTokens(base);
    if (raisedFrom != null && !isFreePiApiKeyConnection(credentials)) {
      console.log(`[FREEPI] raised max_tokens ${raisedFrom} → ${FREEPI_MIN_MAX_TOKENS} (reasoning would have consumed the budget)`);
    }
    // Keep native multimodal images intact ONLY for verified FreePI vision models;
    // for text-only models on both OAuth CLI and API-key lanes, strip raw image blocks
    // (real Tesseract OCR transcripts injected by imageVision plugin remain intact).
    if (isFreePiNativeVisionModel(model)) {
      return adjusted;
    }
    const { body: textOnly, dropped } = stripImageParts(adjusted);
    if (dropped) {
      console.log(`[FREEPI] bridged ${dropped} raw image part(s) → text/OCR mode for ${model}`);
    }
    return textOnly;
  }

  buildHeaders(credentials, stream = true, url, model, body) {
    const headers = super.buildHeaders(credentials, stream, url, model, body);
    if (isFreePiApiKeyConnection(credentials)) {
      delete headers["x-client-version"];
      return headers;
    }
    const token = credentials?.accessToken || credentials?.apiKey;
    const sessionId = token ? getSessionId(token) : randomUUID();
    const adEntry = token ? adTokenMap.get(tokenKey(token)) : null;
    const turnId = adEntry?.turnId || randomUUID();

    headers["x-client-version"] = cliVersion;
    headers["x-session-id"] = sessionId;
    headers["x-turn-id"] = turnId;
    // Only present when attachAdTurn() just served an ad for this token.
    if (adEntry?.token) headers[AD_TOKEN_HEADER] = adEntry.token;

    return headers;
  }

  async extractWithFreePiVisionModel(imageSrc, hint, { credentials, proxyOptions, log, signal, skipQueueLock = false } = {}) {
    if (!imageSrc || signal?.aborted) return null;
    const hintKey = hint ? hint.slice(0, 120) : "";
    const cache = (freepiState.visionBridgeCache ||= new Map());
    const cacheKey = createHash("sha256").update(`${imageSrc}\n${hintKey}`).digest("base64url").slice(0, 28);
    const cached = cache.get(cacheKey);
    if (cached && Date.now() - cached.ts < VISION_CACHE_TTL_MS && cached.description) {
      return { text: cached.description, method: "cache" };
    }

    const promptLines = [
      "Extract all visible text verbatim (OCR) and concisely describe the visual content, layout, colors, labels, numbers, diagrams, or code shown in this image.",
      hint ? `Focus especially on details relevant to this request: ${hint}` : null,
      "Respond directly and factually without extra commentary.",
    ].filter(Boolean).join("\n");

    const makeBody = (visionModel) => ({
      model: visionModel,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: promptLines },
            { type: "image_url", image_url: { url: imageSrc } },
          ],
        },
      ],
      reasoning_effort: "low",
      max_tokens: 1024,
      stream: false,
    });

    let description = null;
    let method = null;
    const cleanOAuthToken = typeof credentials?.accessToken === "string" ? credentials.accessToken.trim() : "";
    const cleanApiKey = typeof credentials?.apiKey === "string" ? credentials.apiKey.trim() : "";

    // Tier 1A: FreePI OAuth CLI native-vision models (particle is free_unlimited, 0 credits)
    if (!isFreePiApiKeyConnection(credentials) && cleanOAuthToken) {
      let releaseLock = () => Promise.resolve();
      try {
        if (!skipQueueLock) {
          releaseLock = await acquireFreePiQueueLock(cleanOAuthToken, signal);
        }
        const sessionId = getSessionId(cleanOAuthToken);
        for (const visionModel of FREEPI_VISION_BRIDGE_MODELS) {
          if (signal?.aborted) break;
          const payload = makeBody(visionModel);
          await attachAdTurn(cleanOAuthToken, sessionId, payload, proxyOptions);
          const adEntry = adTokenMap.get(tokenKey(cleanOAuthToken));
          const headers = {
            Authorization: `Bearer ${cleanOAuthToken}`,
            "Content-Type": "application/json",
            "x-client-version": cliVersion,
            "x-session-id": sessionId,
            "x-turn-id": adEntry?.turnId || randomUUID(),
          };
          if (adEntry?.token) headers[AD_TOKEN_HEADER] = adEntry.token;

          const reqSignal = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
            : AbortSignal.timeout(25000);
          const res = await proxyAwareFetch(
            "https://api.freepi.ai/v1/chat/completions",
            {
              method: "POST",
              headers,
              body: JSON.stringify(payload),
              signal: reqSignal,
            },
            proxyOptions,
          ).catch(() => null);
          if (res?.ok) {
            const json = await res.json().catch(() => null);
            const msgContent = json?.choices?.[0]?.message?.content;
            const extracted = typeof msgContent === "string"
              ? msgContent.trim()
              : Array.isArray(msgContent)
                ? msgContent.filter((p) => p?.type === "text" && p.text).map((p) => p.text).join("\n").trim()
                : "";
            if (extracted) {
              description = extracted;
              method = `freepi-vision:${visionModel}`;
              break;
            }
          }
        }
      } catch (err) {
        log?.warn?.("FREEPI", `Tier 1 OAuth vision bridge error: ${err?.message || err}`);
      } finally {
        await releaseLock().catch(() => {});
      }
    }

    // Tier 1B: FreePI Inference API-key vision lane (parallel, no queue lock needed)
    if (!description && cleanApiKey) {
      try {
        const payload = makeBody(FREEPI_INFERENCE_DEFAULT_MODEL);
        const reqSignal = signal
          ? AbortSignal.any([signal, AbortSignal.timeout(25000)])
          : AbortSignal.timeout(25000);
        const res = await proxyAwareFetch(
          FREEPI_INFERENCE_CHAT_URL,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${cleanApiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: reqSignal,
          },
          proxyOptions,
        ).catch(() => null);
        if (res?.ok) {
          const json = await res.json().catch(() => null);
          const extracted = typeof json?.choices?.[0]?.message?.content === "string"
            ? json.choices[0].message.content.trim()
            : "";
          if (extracted) {
            description = extracted;
            method = `freepi-apikey:${FREEPI_INFERENCE_DEFAULT_MODEL}`;
          }
        }
      } catch (err) {
        log?.warn?.("FREEPI", `Tier 1 API-key vision bridge error: ${err?.message || err}`);
      }
    }

    // Tier 2: Local sharp + Tesseract OCR fallback
    if (!description) {
      const ocrText = await extractWithLocalOcr(imageSrc, { log });
      if (ocrText) {
        description = ocrText;
        method = "local-ocr";
      }
    }

    if (description) {
      cache.set(cacheKey, { description, ts: Date.now() });
      while (cache.size > VISION_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
      return { text: description, method };
    }
    return null;
  }

  async bridgeFreePiVisionBody(body, { model, credentials, proxyOptions, log, signal, skipQueueLock = false } = {}) {
    if (!hasImageParts(body)) return { body, bridgedCount: 0, method: null };
    const hint = getLatestUserHint(body.messages);
    let imageCounter = 0;
    const methods = new Set();

    const transformParts = async (parts) => {
      if (!Array.isArray(parts)) return parts;
      const out = [];
      for (const part of parts) {
        if (part && IMAGE_PART_TYPES.has(part.type)) {
          imageCounter += 1;
          const idx = imageCounter;
          const src = extractImageSrc(part);
          const res = src
            ? await this.extractWithFreePiVisionModel(src, hint, {
                credentials,
                proxyOptions,
                log,
                signal,
                skipQueueLock,
              })
            : null;
          if (res?.method) methods.add(res.method);
          const summary = res?.text
            ? `[Image #${idx} Vision & OCR Context]:\n${res.text}`
            : `[Image #${idx}]: Attached image (${src?.startsWith("data:") ? "embedded raster" : src || "image"})`;
          out.push({ type: "text", text: summary });
        } else if (part && Array.isArray(part.content)) {
          out.push({ ...part, content: await transformParts(part.content) });
        } else {
          out.push(part);
        }
      }
      return out;
    };

    const nextMessages = [];
    for (const msg of body.messages || []) {
      if (msg && Array.isArray(msg.content)) {
        nextMessages.push({ ...msg, content: await transformParts(msg.content) });
      } else {
        nextMessages.push(msg);
      }
    }
    const nextBody = { ...body, messages: nextMessages };
    if (imageCounter > 0) {
      log?.info?.("FREEPI", `Bridged ${imageCounter} image(s) for ${model || "freepi"} via ${Array.from(methods).join("+") || "descriptor"}`);
    }
    return { body: nextBody, bridgedCount: imageCounter, method: Array.from(methods).join("+") || null };
  }

  async execute(params) {
    let execParams = params;
    if (!isFreePiNativeVisionModel(params?.model) && hasImageParts(params?.body)) {
      const { body: bridgedBody } = await this.bridgeFreePiVisionBody(params.body, {
        model: params.model,
        credentials: params.credentials,
        proxyOptions: params.proxyOptions,
        log: params.log,
        signal: params.signal,
      });
      execParams = { ...params, body: bridgedBody };
    }
    if (isFreePiApiKeyConnection(execParams?.credentials)) {
      return this.executeApiKeyRequest(execParams);
    }
    return this.executeOAuthCliRequest(execParams);
  }

  /** Standard parallel-safe OpenAI Chat Completions path (`https://inference.freepi.ai/v1`). */
  async executeApiKeyRequest(params) {
    let result = await super.execute(params);
    if (result?.response?.status === 403 && hasImageParts(params?.body)) {
      try {
        const text = await result.response.clone().text();
        if (/image_input_not_allowed/i.test(text)) {
          const { body: bridgedBody, bridgedCount } = await this.bridgeFreePiVisionBody(params.body, {
            model: params.model,
            credentials: params.credentials,
            proxyOptions: params.proxyOptions,
            log: params.log,
            signal: params.signal,
          });
          if (bridgedCount > 0) {
            result = await super.execute({ ...params, body: bridgedBody });
          } else {
            const { body: strippedBody, dropped } = stripImageParts(params.body);
            if (dropped > 0) result = await super.execute({ ...params, body: strippedBody });
          }
        }
      } catch {
        // Fall through to original result
      }
    }
    return result;
  }

  /** Legacy FreePI OAuth CLI path (`https://api.freepi.ai`) with 1-concurrency lock + ad handshake. */
  async executeOAuthCliRequest(params) {
    const { credentials, proxyOptions, log, signal } = params;
    const token = credentials?.accessToken || credentials?.apiKey;
    const cleanToken = token?.trim?.() || "";
    const tokenStateKey = cleanToken ? tokenKey(cleanToken) : "";
    const sessionId = cleanToken ? getSessionId(cleanToken) : randomUUID();
    const turnId = randomUUID();
    counters.requests += 1;

    // NOTE: Do NOT call GET /ads/next?slot=banner proactively in the background.
    // FreePI upstream now returns 204 and immediately flags that x-session-id,
    // causing every subsequent /v1/chat/completions call with that session ID to
    // fail with 426 upgrade_required ("unofficial Freepi client"). Only invoke
    // launchSessionHandshake if upstream explicitly answers 403 ads_required.

    // 3. Acquire Stream Queue Lock (Strict single concurrency = 1 per account)
    let releaseLock = () => Promise.resolve();
    let queueWaitMs = 0;
    if (cleanToken) {
      const queueStartedAt = Date.now();
      try {
        releaseLock = await acquireFreePiQueueLock(cleanToken, signal);
        queueWaitMs = Date.now() - queueStartedAt;
        if (queueWaitMs >= 1000) {
          // The route handler does not forward custom response headers, so the wait
          // is reported here rather than as x-freepi-queue-ms.
          log?.info?.("FREEPI", `Waited ${queueWaitMs}ms for the account slot`);
        }
      } catch (queueErr) {
        log?.warn?.("FREEPI", `Queue acquisition error: ${queueErr.message}`);
        return {
          response: new Response(
            JSON.stringify({
              error: {
                message: queueErr.message,
                code: queueErr.code || "QUEUE_OVERFLOW",
              },
            }),
            {
              status: 429,
              headers: {
                "Content-Type": "application/json",
                // Retry-After is honest here: the client asked for more
                // concurrency than the account can serve.
                "Retry-After": String(Math.max(1, Math.ceil((queueErr.retryAfterMs || 2000) / 1000))),
              },
            }
          ),
          url: this.buildUrl(params.model, params.stream, 0, credentials),
          headers: {},
          transformedBody: params.body,
        };
      }
    }

    // One ad turn per chat request: fetch banner -> report impression -> carry
    // the ad token on the chat call. Without it upstream answers 426
    // "unofficial Freepi client" and flags the session.
    await attachAdTurn(cleanToken, sessionId, params.body, proxyOptions);

    let result;
    try {
      result = await super.execute(params);

      // If upstream returns 429 concurrent ("one request at a time"), back off with jitter and retry
      if (result?.response?.status === 429 && cleanToken && !signal?.aborted) {
        const retryDelays = Array.isArray(params?.concurrentRetryDelaysMs)
          ? params.concurrentRetryDelaysMs
          : CONCURRENT_RETRY_DELAYS_MS;
        for (let idx = 0; idx < retryDelays.length; idx++) {
          try {
            const text = await result.response.clone().text();
            if (!isFreePiConcurrentError(text)) break;
            counters.upstream429 += 1;
            const baseDelay = retryDelays[idx];
            const maxJitter = Math.min(CONCURRENT_RETRY_JITTER_MS, Math.floor(baseDelay * 0.25));
            const waitMs = baseDelay + (maxJitter > 0 ? Math.floor(Math.random() * maxJitter) : 0);
            log?.info?.("FREEPI", `Detected concurrent lock (429: one request at a time). Waiting ${waitMs}ms before retry (${idx + 1}/${retryDelays.length})...`);
            const resumed = await sleepWithSignal(waitMs, signal);
            if (!resumed) break;
            result = await super.execute(params);
            if (result?.response?.ok || result?.response?.status !== 429) {
              break;
            }
          } catch {
            break;
          }
        }
      }

      // If upstream rejects the client version or flags the session ID (426), lift
      // cliVersion when a minimum is given or rotate to a fresh session ID once.
      if (result?.response?.status === 426 && cleanToken) {
        try {
          const text = await result.response.clone().text();
          const required = parseRequiredCliVersion(text);
          if (required && compareVersions(required, cliVersion) > 0) {
            log?.warn?.("FREEPI", `Client version ${cliVersion} rejected, retrying as ${required}`);
            cliVersion = required;
            result = await super.execute(params);
          } else if (/unofficial|upgrade_required/i.test(text)) {
            const freshSid = rotateSessionId(cleanToken);
            log?.warn?.("FREEPI", `Session flagged with 426, rotating x-session-id → ${freshSid.slice(0, 8)} and retrying once`);
            await attachAdTurn(cleanToken, freshSid, params.body, proxyOptions);
            result = await super.execute(params);
          }
        } catch {
          // Fall through to the original result
        }
      }

      // If upstream returns 403 ads_required, automatically unblock via launch/impression cycle and retry once
      if (result?.response?.status === 403 && cleanToken) {
        try {
          const cloned = result.response.clone();
          const text = await cloned.text();
          if (text.includes("ads_required")) {
            log?.info?.("FREEPI", "Detected ads_required (403), triggering ad handshake and retrying...");
            await attachAdTurn(cleanToken, sessionId, params.body, proxyOptions);
            result = await super.execute(params);
          } else if (/image_input_not_allowed/i.test(text)) {
            const { body: bridgedBody, bridgedCount } = await this.bridgeFreePiVisionBody(params.body, {
              model: params.model,
              credentials: params.credentials,
              proxyOptions: params.proxyOptions,
              log,
              signal,
              skipQueueLock: true,
            });
            if (bridgedCount > 0 && !hasImageParts(bridgedBody)) {
              log?.warn?.("FREEPI", `Upstream rejected image input on ${params.model}, retrying once with ${bridgedCount} bridged image(s)`);
              result = await super.execute({ ...params, body: bridgedBody });
            } else {
              const { body: strippedBody, dropped } = stripImageParts(params.body);
              if (dropped > 0) {
                log?.warn?.("FREEPI", `Upstream rejected image input on ${params.model}, retrying once with ${dropped} image part(s) stripped`);
                result = await super.execute({ ...params, body: strippedBody });
              }
            }
          } else if (PIN_MISMATCH_RE.test(text)) {
            log?.warn?.("FREEPI", "Rejected: Conversation belongs to another FreePI account. New conversation required.");
          }
        } catch {
          // Fall through to original result
        }
      }

      // If upstream rejects with 409 concurrent_session (orphaned sessions after restart),
      // clear other sessions once via POST /session/reset and retry.
      if (result?.response?.status === 409 && cleanToken) {
        try {
          const text = await result.response.clone().text();
          if (text.includes("concurrent_session")) {
            log?.info?.("FREEPI", "Detected concurrent_session (409), resetting stale sessions and retrying...");
            if (await resetFreePiSessions(cleanToken, proxyOptions)) {
              result = await super.execute(params);
            }
          }
        } catch {
          // Fall through to original result
        }
      }

      if (result?.response?.status === 401) counters.authFailures += 1;

      // 4. A pin-mismatch sentence can arrive as a normal 200. Turn it into the 403 the
      //    fallback path already understands, before anything reaches the client.
      if (result?.response?.ok && result.response.body) {
        const peek = await peekStreamForPinMismatch(result.response);
        if (peek.matched) {
          log?.warn?.("FREEPI", "Upstream opened with the conversation-pin sentence → retrying on the owning account");
          counters.pinTextMatches = (counters.pinTextMatches || 0) + 1;
          releaseLock();
          return { response: syntheticPinMismatch() };
        }
        result.response = wrapStreamWithQueueLock(peek.response, releaseLock, signal);
        return result;
      }

      // For non-streaming or errored responses, release lock immediately
      releaseLock(signal?.aborted ? { aborted: true } : undefined);
      return result;
    } catch (err) {
      releaseLock(signal?.aborted ? { aborted: true } : undefined);
      throw err;
    }
  }
}
