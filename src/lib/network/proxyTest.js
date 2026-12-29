import { ProxyAgent, Socks5ProxyAgent, fetch as undiciFetch } from "undici";
import { assertPublicUrlResolved } from "@/shared/utils/ssrfGuard.js";

const DEFAULT_TEST_URL = "https://1.1.1.1/cdn-cgi/trace";
const FALLBACK_TEST_URLS = [
  "https://checkip.amazonaws.com",
  "https://api.ipify.org",
  "https://icanhazip.com",
];
const DEFAULT_TIMEOUT_MS = 8000;

function getErrorMessage(err) {
  if (!err) return "Unknown error";
  if (err.name === "AbortError" || err.name === "TimeoutError") return "Proxy test timed out";
  const causeMsg = err.cause?.message;
  if (causeMsg) return `${err.message} (${causeMsg})`;
  return err.message || String(err);
}

function normalizeString(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function isPublicIpv4(ip) {
  const parts = String(ip || "").trim().split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

function createAgentForProxy(normalizedProxyUrl, timeoutMs) {
  const parsed = new URL(normalizedProxyUrl);
  const proto = parsed.protocol.toLowerCase();
  if (proto !== "http:" && proto !== "https:" && proto !== "socks5:" && proto !== "socks5h:") {
    throw new Error(`Unsupported proxy protocol: ${proto}`);
  }
  const cleanUrl = proto === "socks5h:"
    ? normalizedProxyUrl.replace(/^socks5h:/i, "socks5:")
    : normalizedProxyUrl;
  if (proto === "socks5:" || proto === "socks5h:") {
    return new Socks5ProxyAgent(cleanUrl, {
      connectTimeout: Math.min(timeoutMs, 4500),
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
  }
  return new ProxyAgent({
    uri: cleanUrl,
    connect: { timeout: Math.min(timeoutMs, 4500) },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    pipelining: 1,
  });
}

async function singleTestFetch(normalizedProxyUrl, targetUrl, timeoutMs) {
  let dispatcher = null;
  const startedAt = Date.now();
  try {
    try {
      dispatcher = createAgentForProxy(normalizedProxyUrl, timeoutMs);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: `Invalid proxy configuration: ${getErrorMessage(err)}`,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let raceTimer = null;

    try {
      const res = await Promise.race([
        undiciFetch(targetUrl, {
          method: "GET",
          dispatcher,
          signal: controller.signal,
          redirect: "manual",
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Connection": "close",
          },
        }),
        new Promise((_, reject) => {
          raceTimer = setTimeout(() => reject(new Error("Proxy test timed out")), timeoutMs + 300);
        }),
      ]);

      const elapsedMs = Date.now() - startedAt;

      if (res.status === 407 || res.status === 402) {
        await res.body?.cancel?.().catch(() => {});
        return {
          ok: false,
          status: res.status,
          statusText: "Proxy Authentication Required",
          url: targetUrl,
          authFailed: true,
          error: `HTTP ${res.status} Proxy Authentication Required`,
          elapsedMs,
          latencyMs: elapsedMs,
        };
      }

      if (res.status === 429) {
        await res.body?.cancel?.().catch(() => {});
        return {
          ok: false,
          status: 429,
          statusText: "Too Many Requests",
          url: targetUrl,
          rateLimited: true,
          error: "HTTP 429 Rate limit on target via proxy",
          elapsedMs,
          latencyMs: elapsedMs,
        };
      }

      const isSuccess = res.ok || (res.status >= 300 && res.status < 400);
      let egressIp = null;
      let loc = null;
      let warp = null;

      if (isSuccess) {
        try {
          const bodyText = await res.text();
          const ipMatch = bodyText.match(/^ip=([^\r\n]+)/m);
          if (ipMatch) {
            egressIp = ipMatch[1].trim();
          } else {
            const anyIp = bodyText.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
            if (anyIp && isPublicIpv4(anyIp[1])) egressIp = anyIp[1];
          }
          const locMatch = bodyText.match(/^loc=([^\r\n]+)/m);
          if (locMatch) loc = locMatch[1].trim();
          const warpMatch = bodyText.match(/^warp=([^\r\n]+)/m);
          if (warpMatch) warp = warpMatch[1].trim();
        } catch {}
      } else {
        await res.body?.cancel?.().catch(() => {});
      }

      return {
        ok: isSuccess,
        status: res.status,
        statusText: res.statusText,
        url: targetUrl,
        elapsedMs,
        latencyMs: elapsedMs,
        egressIp,
        loc,
        warp,
        error: isSuccess ? null : `HTTP ${res.status} ${res.statusText || ""}`.trim(),
      };
    } catch (err) {
      const elapsedMs = Date.now() - startedAt;
      return {
        ok: false,
        status: 502,
        error: `Proxy request failed: ${getErrorMessage(err)}`,
        elapsedMs,
        latencyMs: elapsedMs,
      };
    } finally {
      clearTimeout(timer);
      if (raceTimer) clearTimeout(raceTimer);
    }
  } finally {
    try {
      await Promise.race([Promise.resolve(dispatcher?.destroy?.() ?? dispatcher?.close?.()), new Promise((r) => setTimeout(r, 200))]);
    } catch {}
  }
}

export async function testProxyUrl({ proxyUrl, testUrl, timeoutMs } = {}) {
  const normalizedProxyUrl = normalizeString(proxyUrl);
  if (!normalizedProxyUrl) {
    return { ok: false, status: 400, error: "Proxy URL is required" };
  }

  const customTestUrl = normalizeString(testUrl);
  const normalizedTestUrl = customTestUrl || DEFAULT_TEST_URL;
  try {
    const parsedTest = new URL(normalizedTestUrl);
    if (parsedTest.protocol !== "http:" && parsedTest.protocol !== "https:") {
      return { ok: false, status: 400, error: "testUrl must be http(s)" };
    }
    await assertPublicUrlResolved(parsedTest.toString());
  } catch {
    return { ok: false, status: 400, error: "testUrl not allowed (public address required)" };
  }

  try {
    const parsedProxy = new URL(normalizedProxyUrl);
    const proto = parsedProxy.protocol.toLowerCase();
    if (!["http:", "https:", "socks5:", "socks5h:"].includes(proto)) {
      return { ok: false, status: 400, error: "proxyUrl must be http, https, or socks5" };
    }
  } catch {
    return { ok: false, status: 400, error: "Invalid proxy URL" };
  }

  const timeoutMsRaw = Number(timeoutMs);
  const normalizedTimeoutMs =
    Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0
      ? Math.min(Math.max(timeoutMsRaw, 1500), 30000)
      : DEFAULT_TIMEOUT_MS;

  const first = await singleTestFetch(normalizedProxyUrl, normalizedTestUrl, normalizedTimeoutMs);
  if (first.ok || first.authFailed || first.status === 400 || customTestUrl) {
    return first;
  }

  // Fallback echo endpoint if default endpoint was rate-limited or blocked
  for (const fallbackUrl of FALLBACK_TEST_URLS) {
    const alt = await singleTestFetch(normalizedProxyUrl, fallbackUrl, normalizedTimeoutMs);
    if (alt.ok || alt.authFailed) return alt;
  }
  return first;
}
