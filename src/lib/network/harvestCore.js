// harvestCore.js — Proxy Harvest, Multi-Pass Validation & 7-Day Residential Lifecycle Backend
import fs from "node:fs";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { ProxyAgent, Socks5ProxyAgent, fetch as undiciFetch } from "undici";
import { DATACENTER_KEYWORDS, FORBIDDEN_NON_RESI_HOSTS, maskProxyUrl } from "./residentialProxyEngine.js";

export const SEVEN_DAY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const COOLDOWN_TTL_MS = 30 * 60 * 1000;
export const AUTH_COOLDOWN_TTL_MS = 6 * 60 * 60 * 1000;
export const BLOCKED_COUNTRY_CODES = new Set(["IR", "RU", "BY", "KP", "SY", "CU", "SD", "SS", "AF", "VE", "MM"]);
const AI_PROBE_URLS = [
  "https://opencode.ai/zen/v1/models",
  "https://abliterator.ai/v1/models",
];

export const HARVEST_FEEDS = [
  "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=https&timeout=10000&country=all&ssl=yes&anonymity=all",
  "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=socks5&timeout=10000&country=all",
  "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/https/data.txt",
  "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/socks5/data.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt",
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt",
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt",
  "https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/prxchk/proxy-list/main/socks5.txt",
  "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/http/global/http_checked.txt",
  "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/socks5/global/socks5_checked.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/https.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/socks5.txt",
  "https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt",
  "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/http.txt",
  "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/socks5.txt",
  "https://raw.githubusercontent.com/tuanminpay/live-proxy/master/http.txt",
  "https://raw.githubusercontent.com/tuanminpay/live-proxy/master/socks5.txt",
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt",
  "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/https.txt",
  "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/socks5.txt",
  "https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks5.txt",
  "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/http/data.txt",
  "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&proxy_format=protocolipport&format=text",
  "https://raw.githubusercontent.com/ClearProxy/checked-proxy-list/main/http/raw/all.txt",
  "https://raw.githubusercontent.com/ClearProxy/checked-proxy-list/main/socks5/raw/all.txt",
  "https://raw.githubusercontent.com/dpangestuw/Free-Proxy/main/http_proxies.txt",
  "https://raw.githubusercontent.com/dpangestuw/Free-Proxy/main/socks5_proxies.txt",
  "https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-https.txt",
  "https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks5.txt",
  "https://raw.githubusercontent.com/zloi-user/hideip.me/main/http.txt",
  "https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks5.txt",
  "https://raw.githubusercontent.com/mmpx12/proxy-list/master/https.txt",
  "https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks5.txt",
  "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt",
  "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/socks5_proxies.txt",
  "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt",
  "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks5.txt",
  "https://spys.me/proxy.txt",
  "https://spys.me/socks.txt",
  "https://www.proxy-list.download/api/v1/get?type=https",
  "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/socks5/data.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXY_LIST/master/https.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXY_LIST/master/socks5.txt",
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt",
  "https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt",
  "https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/https/https.txt",
  "https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/socks5/socks5.txt",
  "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/http.txt",
  "https://raw.githubusercontent.com/komutan234/Proxy-List-Free/main/proxies/socks5.txt",
  "https://raw.githubusercontent.com/r00tee/Proxy-List/main/Https.txt",
  "https://raw.githubusercontent.com/r00tee/Proxy-List/main/Socks5.txt",
];

const CONCURRENCY_LIMIT = 72;
export const PROBE_TIMEOUT_MS = 9500;
export const TCP_PRECHECK_TIMEOUT_MS = 5000;
export const MAX_ACCEPTABLE_LATENCY_MS = 12000;
export const MAX_ACCEPTABLE_JITTER_MS = 6000;
export const COOLDOWN_PATH = "/home/ubuntu/.aries-router/harvest_cooldown.json";
const POOL_JSON_PATH = "/home/ubuntu/.aries-router/residential_fresh_pool.json";
const ALIVE_TXT_PATH = "/home/ubuntu/resi-fresh-alive.txt";
const ASN_CACHE_PATH = "/home/ubuntu/.aries-router/asn_cache.json";
const CONFIG_PATH = "/home/ubuntu/.aries-router/harvester_config.json";
const PINNED_POOL_IDS = new Set(["warp-local-40000"]);
const VPS_PUBLIC_IP = process.env.VPS_PUBLIC_IP || "43.163.99.76";

export const HEDGED_GATEWAY_PROVIDERS = new Set([
  "freepi",
  "openai-compatible-chat-9740f686-c63d-4c73-9802-d7653278f09c",
]);

// Providers whose upstream rate-limit is per-account (not per-IP) and perform
// significantly faster/more reliably via local Cloudflare WARP (127.0.0.1:40000)
// than brittle scraped/shared SOCKS5 relays.
export const WARP_PREFERRED_PROVIDERS = new Set([
  "freepi",
  "venice",
  "aws-quick",
  "glm",
  "dahl",
  "tokenharbor",
  "openai-compatible-chat-a3747966-47c1-4eb5-a639-7e70bc09ab5d",
  "openai-compatible-chat-57c602b9-fe38-4540-8572-aeef9113ea75",
  "openai-compatible-chat-82690bbb-dec8-4676-b490-7f6f5b8325dc",
]);

const DATACENTER_WORD_RE = /\b(aws|ovh|vps|vpn|tor|cdn|colo|cloud|server|servers|proxy|warp|dedi|hosted|wholesale|transit|backbone|your-server)\b/i;
const EDUCATION_RE = /(\buniversity\b|\bcollege\b|\bschool\b|\beducational\b|\bacademi\b|\buniversitas\b|\bcampus\b|\bsurfnet\b|\bresearch\s+network\b|\.edu\b|\.ac\.[a-z]{2}\b)/i;
const REVERSE_DC_RE = /(?:^|\.)(?:ec2-|vps-|cloud-|server-|dedi-|hosted-|static-ip-.*host|compute\.amazonaws\.com|googleusercontent\.com)/i;

const PROBE_ENDPOINTS = [
  "https://1.1.1.1/cdn-cgi/trace",
  "https://icanhazip.com",
  "https://checkip.amazonaws.com",
  "https://1.0.0.1/cdn-cgi/trace",
  "https://api.ipify.org",
  "https://cloudflare.com/cdn-cgi/trace",
];

const WARP_TRACE_ENDPOINTS = [
  "https://1.1.1.1/cdn-cgi/trace",
  "https://1.0.0.1/cdn-cgi/trace",
  "https://cloudflare.com/cdn-cgi/trace",
];

const LOCAL_ONLY_PROVIDER_IDS = new Set([
  "local-device",
  "ollama-local",
  "coqui",
  "tortoise",
]);

export function isPublicIpv4(ip) {
  const parts = String(ip || "").trim().split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 169 && b === 254) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 1 && (b === 0 || b === 1)) return false;
  if (a === 8 && (b === 8 || b === 4)) return false;
  return true;
}

export function isForbiddenProxyHost(host) {
  const h = String(host || "").trim().toLowerCase();
  if (!h) return true;
  if (h === VPS_PUBLIC_IP || FORBIDDEN_NON_RESI_HOSTS.has(h)) return true;
  if (h.endsWith(".pvdata.host") || h.endsWith(".stealthtunnel.net") || h.endsWith(".floppydata.com")) return true;
  if (EDUCATION_RE.test(h)) return true;
  if (net.isIPv4(h) && !isPublicIpv4(h)) return true;
  return false;
}

export function parseProxyParts(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  let normalized = raw;
  if (!/^[a-z0-9]+:\/\//i.test(raw)) {
    const segs = raw.split(":");
    if (segs.length === 4 && /^\d+$/.test(segs[1])) {
      normalized = `http://${encodeURIComponent(segs[2])}:${encodeURIComponent(segs[3])}@${segs[0]}:${segs[1]}`;
    } else {
      normalized = `http://${raw}`;
    }
  }
  try {
    const u = new URL(normalized);
    const proto = u.protocol.toLowerCase();
    if (!["http:", "https:", "socks5:", "socks5h:"].includes(proto)) return null;
    const protocol = proto === "socks5h:" ? "socks5" : proto.replace(":", "");
    const explicitPort = Number(u.port) || (protocol === "socks5" ? 1080 : protocol === "https" ? 443 : 80);
    const host = u.hostname;
    if (!host || !explicitPort || explicitPort < 1 || explicitPort > 65535) return null;
    const authPart = u.username ? `${u.username}:${u.password || ""}@` : "";
    const hostPart = host.includes(":") ? `[${host}]` : host;
    const proxyUrl = `${protocol}://${authPart}${hostPart}:${explicitPort}`;
    const port = explicitPort;
    return { proxyUrl, protocol, host, port };
  } catch {
    return null;
  }
}

export function tcpPrecheck(proxyInput, timeoutMs = TCP_PRECHECK_TIMEOUT_MS) {
  const parsed = parseProxyParts(proxyInput);
  if (!parsed || isForbiddenProxyHost(parsed.host)) return Promise.resolve({ ok: false, tcpMs: null });
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (v) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        resolve({ ok: v, tcpMs: v ? Date.now() - startedAt : null });
      }
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    try {
      socket.connect(parsed.port, parsed.host);
    } catch {
      done(false);
    }
  });
}

async function resolveIngressIp(host) {
  if (net.isIPv4(host)) return host;
  try {
    const res = await dns.lookup(host, { family: 4 });
    return res?.address || host;
  } catch {
    return host;
  }
}

function createProbeAgent(proxyUrl, timeoutMs) {
  const parsed = new URL(proxyUrl);
  const proto = parsed.protocol.toLowerCase();
  if (proto === "socks5:" || proto === "socks5h:") {
    const clean = proto === "socks5h:" ? proxyUrl.replace(/^socks5h:/i, "socks5:") : proxyUrl;
    return new Socks5ProxyAgent(clean, {
      connectTimeout: Math.min(timeoutMs, 5000),
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
  }
  return new ProxyAgent({
    uri: proxyUrl,
    connect: { timeout: Math.min(timeoutMs, 5000) },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    pipelining: 1,
  });
}

async function probeOnce(proxyInput, timeoutMs = PROBE_TIMEOUT_MS, echoUrl = PROBE_ENDPOINTS[0]) {
  const parsed = parseProxyParts(proxyInput);
  if (!parsed) return { ok: false, reason: "Invalid proxy URL" };

  let dispatcher;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    dispatcher = createProbeAgent(parsed.proxyUrl, timeoutMs);
    const startedAt = Date.now();
    const res = await Promise.race([
      undiciFetch(echoUrl, {
        dispatcher,
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36",
          "Connection": "close",
        },
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs + 300)),
    ]);
    clearTimeout(timer);
    const elapsedMs = Date.now() - startedAt;

    if (res.status === 407 || res.status === 402) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, authFailed: true, reason: `HTTP ${res.status} Proxy Authentication Required` };
    }
    if (res.status === 429) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: 429, rateLimited: true, reason: "HTTP 429 Rate limited" };
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, status: res.status, reason: `HTTP ${res.status}` };
    }

    const bodyText = await res.text();
    const fields = {};
    for (const line of bodyText.split("\n")) {
      const idx = line.indexOf("=");
      if (idx > 0) fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    let egressIp = fields.ip || null;
    if (!egressIp) {
      const m = bodyText.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
      if (m) egressIp = m[1];
    }
    if (!isPublicIpv4(egressIp) || egressIp === VPS_PUBLIC_IP) {
      return { ok: false, reason: `Invalid or leaked egress IP (${egressIp || "none"})` };
    }
    return {
      ok: true,
      status: res.status,
      proxyUrl: parsed.proxyUrl,
      protocol: parsed.protocol,
      host: parsed.host,
      egressIp,
      loc: fields.loc || null,
      warp: fields.warp || null,
      elapsedMs,
    };
  } catch (err) {
    const msg = err?.name === "AbortError" ? `Timed out after ${timeoutMs}ms` : (err?.cause?.message || err?.message || "Probe failed");
    return { ok: false, reason: msg };
  } finally {
    clearTimeout(timer);
    try { await Promise.race([Promise.resolve(dispatcher?.destroy?.() ?? dispatcher?.close?.()), new Promise((r) => setTimeout(r, 200))]); } catch {}
  }
}

export async function probeProxyMultiPass(proxyInput, passes = 2, timeoutMs = PROBE_TIMEOUT_MS, { requireAllPasses = true, requireStaticEgress = true } = {}) {
  const parsed = parseProxyParts(proxyInput);
  if (!parsed || isForbiddenProxyHost(parsed.host)) {
    return { ok: false, verdict: "invalid_url", reason: "Invalid or forbidden proxy URL", passes: [] };
  }

  const attempts = Math.max(1, Math.min(Number(passes) || 2, 3));
  const passResults = [];
  const latencies = [];
  let lastOk = null;
  let lastFail = null;

  for (let i = 0; i < attempts; i++) {
    const primaryUrl = PROBE_ENDPOINTS[i % PROBE_ENDPOINTS.length];
    let r = await probeOnce(parsed.proxyUrl, timeoutMs, primaryUrl);
    if (!r.ok && !r.rateLimited && !r.authFailed && r.status && r.status >= 400 && r.status < 600) {
      // Echo endpoint itself might block/403 an egress IP; confirm with an independent echo host
      const altUrl = PROBE_ENDPOINTS[(i + 2) % PROBE_ENDPOINTS.length];
      r = await probeOnce(parsed.proxyUrl, timeoutMs, altUrl);
    }
    passResults.push({
      pass: i + 1,
      ok: Boolean(r.ok),
      status: r.status || null,
      egressIp: r.egressIp || null,
      latencyMs: r.elapsedMs || null,
      reason: r.ok ? "OK" : (r.reason || "Failed"),
    });

    if (r.ok) {
      latencies.push(r.elapsedMs);
      lastOk = r;
    } else {
      lastFail = r;
      if (r.rateLimited) {
        return {
          ok: false,
          verdict: "rate_limited",
          rateLimited: true,
          status: 429,
          reason: r.reason,
          passes: passResults,
        };
      }
      if (r.authFailed) {
        return {
          ok: false,
          verdict: "auth_failed",
          authFailed: true,
          status: r.status,
          reason: r.reason,
          passes: passResults,
        };
      }
      if (requireAllPasses) {
        return {
          ok: false,
          verdict: "tls_failed",
          status: r.status || 502,
          reason: `Pass ${i + 1}/${attempts} failed: ${r.reason || "timeout"}`,
          passes: passResults,
        };
      }
    }
  }

  if (!lastOk || (requireAllPasses && passResults.some((p) => !p.ok))) {
    return {
      ok: false,
      verdict: "tls_failed",
      reason: lastFail?.reason || "Probe failed: proxy dead or timeout",
      passes: passResults,
    };
  }

  const distinctEgress = new Set(passResults.filter((p) => p.ok && p.egressIp).map((p) => p.egressIp));
  if (requireStaticEgress && distinctEgress.size > 1) {
    return {
      ok: false,
      verdict: "rotating_egress",
      reason: `Egress rotated between passes (${Array.from(distinctEgress).join(" -> ")})`,
      egressIp: lastOk.egressIp,
      passes: passResults,
    };
  }

  const avgLat = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  const jitterMs = latencies.length > 1 ? Math.max(...latencies) - Math.min(...latencies) : 0;
  if (avgLat > MAX_ACCEPTABLE_LATENCY_MS) {
    return {
      ok: false,
      verdict: "tls_failed",
      reason: `Latency too high (${avgLat}ms > ${MAX_ACCEPTABLE_LATENCY_MS}ms)`,
      latencyMs: avgLat,
      jitterMs,
      egressIp: lastOk.egressIp,
      passes: passResults,
    };
  }
  if (jitterMs > MAX_ACCEPTABLE_JITTER_MS) {
    return {
      ok: false,
      verdict: "tls_failed",
      reason: `Jitter too high (${jitterMs}ms > ${MAX_ACCEPTABLE_JITTER_MS}ms)`,
      latencyMs: avgLat,
      jitterMs,
      egressIp: lastOk.egressIp,
      passes: passResults,
    };
  }

  const ingressIp = await resolveIngressIp(parsed.host);

  return {
    ok: true,
    proxyUrl: parsed.proxyUrl,
    protocol: parsed.protocol,
    ingressIp,
    egressIp: lastOk.egressIp,
    latencyMs: avgLat,
    jitterMs,
    loc: lastOk.loc,
    passesOk: passResults.filter((p) => p.ok).length,
    passes: passResults,
  };
}

export async function runWithConcurrency(items, concurrency, fn, shouldStop = null) {
  let index = 0;
  async function worker() {
    while (index < items.length) {
      if (typeof shouldStop === "function" && shouldStop()) return;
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

export function classifySourceKind(url, { fromCustomFeed = false } = {}) {
  if (fromCustomFeed) return "custom-feed";
  const s = String(url || "");
  if (s.includes("127.0.0.1:40000")) return "local-warp";
  if (/:\/\/[^@]+@/.test(s)) return "credentialed";
  return "public-feed";
}

const _asnMemCache = new Map();
let _asnDiskLoaded = false;
let _ipApiBlockedUntil = 0;

function loadAsnDiskCache() {
  if (_asnDiskLoaded) return;
  _asnDiskLoaded = true;
  try {
    if (fs.existsSync(ASN_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(ASN_CACHE_PATH, "utf8") || "{}");
      const now = Date.now();
      for (const [ip, info] of Object.entries(raw)) {
        if (info && typeof info === "object" && (info.isp || info.as || info.org)) {
          if (!info._cachedAt || now - info._cachedAt < SEVEN_DAY_TTL_MS) {
            _asnMemCache.set(ip, info);
          }
        }
      }
    }
  } catch {}
}

function saveAsnDiskCache() {
  try {
    const obj = {};
    let count = 0;
    for (const [k, v] of _asnMemCache.entries()) {
      obj[k] = v;
      if (++count >= 5000) break;
    }
    fs.mkdirSync(path.dirname(ASN_CACHE_PATH), { recursive: true });
    fs.writeFileSync(ASN_CACHE_PATH, JSON.stringify(obj));
  } catch {}
}

async function lookupSingleFallbackAsn(ip) {
  try {
    const res = await undiciFetch(`https://ipwho.is/${ip}`, {
      headers: { "User-Agent": "AriesRouter/1.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const d = await res.json();
      if (d && d.success !== false && (d.connection?.isp || d.connection?.org || d.connection?.asn)) {
        return {
          query: ip,
          status: "success",
          country: d.country || "Unknown",
          countryCode: d.country_code || null,
          city: d.city || null,
          isp: d.connection?.isp || d.connection?.org || null,
          org: d.connection?.org || d.connection?.isp || null,
          as: d.connection?.asn ? `AS${d.connection.asn} ${d.connection.org || ""}`.trim() : null,
          domain: d.connection?.domain || null,
          hosting: d.type === "hosting" || Boolean(d.security?.hosting),
          proxy: Boolean(d.security?.proxy),
          security_hosting: Boolean(d.security?.hosting),
          security_vpn: Boolean(d.security?.vpn),
          security_tor: Boolean(d.security?.tor),
          security_proxy: Boolean(d.security?.proxy),
          mobile: false,
          source: "ipwho.is",
          _cachedAt: Date.now(),
        };
      }
    }
  } catch {}

  try {
    const res = await undiciFetch(`https://ipinfo.io/${ip}/json`, {
      headers: { "User-Agent": "AriesRouter/1.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const d = await res.json();
      if (d?.ip && d?.org) {
        return {
          query: ip,
          status: "success",
          country: d.country || null,
          countryCode: d.country || null,
          city: d.city || null,
          isp: d.org,
          org: d.org,
          as: d.org,
          reverse: d.hostname || null,
          hosting: false,
          proxy: false,
          mobile: false,
          source: "ipinfo.io",
          _cachedAt: Date.now(),
        };
      }
    }
  } catch {}
  return null;
}

export async function lookupAsnBatch(ips = []) {
  loadAsnDiskCache();
  const unique = Array.from(new Set((ips || []).filter((ip) => isPublicIpv4(ip))));
  const out = {};
  const missing = [];
  for (const ip of unique) {
    if (_asnMemCache.has(ip)) out[ip] = _asnMemCache.get(ip);
    else missing.push(ip);
  }

  let updated = false;
  if (missing.length > 0 && Date.now() >= _ipApiBlockedUntil) {
    for (let i = 0; i < missing.length; i += 90) {
      if (Date.now() < _ipApiBlockedUntil) break;
      const chunk = missing.slice(i, i + 90);
      try {
        const res = await undiciFetch(
          "http://ip-api.com/batch?fields=query,status,country,countryCode,city,isp,org,as,asname,reverse,hosting,proxy,mobile",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(chunk),
            signal: AbortSignal.timeout(6000),
          }
        );
        const rl = Number(res.headers.get("x-rl"));
        const ttl = Number(res.headers.get("x-ttl"));
        if (res.status === 429 || (Number.isFinite(rl) && rl <= 1)) {
          _ipApiBlockedUntil = Date.now() + (Number.isFinite(ttl) && ttl > 0 ? (ttl + 2) * 1000 : 62000);
        }
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (row?.status === "success" && row?.query) {
                row.source = "ip-api.com";
                row._cachedAt = Date.now();
                out[row.query] = row;
                _asnMemCache.set(row.query, row);
                updated = true;
              }
            }
          }
        }
      } catch {}
    }
  }

  const stillMissing = missing.filter((ip) => !out[ip]);
  if (stillMissing.length > 0) {
    await runWithConcurrency(stillMissing.slice(0, 60), 6, async (ip) => {
      const info = await lookupSingleFallbackAsn(ip);
      if (info) {
        out[ip] = info;
        _asnMemCache.set(ip, info);
        updated = true;
      }
    });
  }

  if (updated) saveAsnDiskCache();
  return out;
}

export function classifyAsnStrict(info, { strictNoProxyFlag = true } = {}) {
  if (!info || (!info.isp && !info.as && !info.org)) {
    return {
      ok: false,
      isResidential: false,
      ipType: "unverified",
      networkClass: "unverified",
      proxyFlagged: false,
      reason: "ASN metadata unavailable",
    };
  }
  const combined = `${info.isp || ""} ${info.org || ""} ${info.as || ""} ${info.asname || ""} ${info.reverse || ""} ${info.domain || ""}`.toLowerCase();
  const isHosting = info.hosting === true || info.security_hosting === true;
  const isVpnOrTor = info.security_vpn === true || info.security_tor === true;
  const matchedKw = DATACENTER_KEYWORDS.find((kw) => combined.includes(kw)) || null;
  const matchedWord = DATACENTER_WORD_RE.test(combined);
  const reverseDc = info.reverse ? REVERSE_DC_RE.test(info.reverse) : false;
  const isEdu = EDUCATION_RE.test(combined);
  const isMobile = info.mobile === true;
  const proxyFlagged = info.proxy === true || info.security_proxy === true;
  const countryCode = String(info.countryCode || info.loc || "").toUpperCase();
  if (countryCode && BLOCKED_COUNTRY_CODES.has(countryCode)) {
    return {
      ok: false,
      isResidential: false,
      ipType: "blocked_region",
      networkClass: "blocked_region",
      proxyFlagged,
      reason: `Blocked/sanctioned region for AI providers (${countryCode})`,
    };
  }

  if (isHosting || isVpnOrTor || matchedKw || matchedWord || reverseDc) {
    const dcReason = matchedKw
      ? `Datacenter/VPN keyword: ${matchedKw}`
      : isVpnOrTor
        ? `VPN/Tor ASN: ${info.isp || ""}`
        : reverseDc
          ? `Cloud/VPS reverse DNS: ${info.reverse}`
          : `Hosting/DC ASN: ${info.isp || info.as || ""}`;
    return {
      ok: !strictNoProxyFlag,
      isResidential: false,
      ipType: "datacenter",
      networkClass: isVpnOrTor ? "vpn" : "datacenter",
      proxyFlagged,
      reason: strictNoProxyFlag ? dcReason : `${dcReason} (allowed: Anti-429 OFF)`,
    };
  }

  if (isEdu) {
    return {
      ok: !strictNoProxyFlag,
      isResidential: false,
      ipType: "datacenter",
      networkClass: "education",
      proxyFlagged,
      reason: strictNoProxyFlag
        ? `Campus/Edu ISP: ${info.isp || ""}`
        : `Campus/Edu ISP allowed (Anti-429 OFF): ${info.isp || ""}`,
    };
  }

  if (proxyFlagged && strictNoProxyFlag) {
    return {
      ok: false,
      isResidential: false,
      ipType: "residential",
      networkClass: "proxy_flagged",
      proxyFlagged: true,
      reason: `IP flagged as public proxy (${info.isp || "ISP"})`,
    };
  }

  return {
    ok: true,
    isResidential: true,
    ipType: "residential",
    networkClass: isMobile ? "mobile" : "residential",
    proxyFlagged,
    reason: isMobile ? "Verified mobile carrier" : "Verified residential ISP",
  };
}

const _cooldown = { at: 0, map: new Map() };
function loadCooldown() {
  try {
    if (Date.now() - _cooldown.at > 60000) {
      const raw = JSON.parse(fs.readFileSync(COOLDOWN_PATH, "utf8") || "{}");
      const now = Date.now();
      const entries = raw?.entries && typeof raw.entries === "object" ? raw.entries : raw;
      const clean = new Map();
      for (const [k, v] of Object.entries(entries || {})) {
        if (typeof v === "object" && v?.at) {
          const ttl = v.ttlMs || COOLDOWN_TTL_MS;
          if (now - v.at < ttl) clean.set(k, v);
        } else if (typeof v === "string") {
          const exp = Date.parse(v);
          if (Number.isFinite(exp) && exp > now) {
            clean.set(k, { reason: "cooldown", at: now, ttlMs: exp - now });
          }
        }
      }
      _cooldown.map = clean;
      _cooldown.at = now;
    }
  } catch {
    _cooldown.map = new Map();
  }
  return _cooldown.map;
}
export function recordCooldownProxies(entries = [], defaultTtlMs = COOLDOWN_TTL_MS) {
  try {
    const m = loadCooldown();
    const now = Date.now();
    for (const e of entries) {
      if (e?.url) {
        const ttlMs = e.ttlMs || (String(e.reason || "").includes("407") ? AUTH_COOLDOWN_TTL_MS : defaultTtlMs);
        m.set(String(e.url).toLowerCase(), { reason: e.reason || "rate_limited", at: now, ttlMs });
      }
    }
    fs.mkdirSync(path.dirname(COOLDOWN_PATH), { recursive: true });
    fs.writeFileSync(COOLDOWN_PATH, JSON.stringify(Object.fromEntries(m)));
    _cooldown.at = now;
  } catch {}
}
export function clearCooldownProxy(url) {
  try {
    const m = loadCooldown();
    if (m.delete(String(url || "").toLowerCase())) {
      fs.writeFileSync(COOLDOWN_PATH, JSON.stringify(Object.fromEntries(m)));
      _cooldown.at = Date.now();
    }
  } catch {}
}
export function loadCooldownMap() { return loadCooldown(); }
export function getCooldownSummary() {
  const m = loadCooldown();
  return { count: m.size };
}
function isCool(url) {
  const e = loadCooldown().get(String(url || "").toLowerCase());
  if (!e) return false;
  const ttl = e.ttlMs || COOLDOWN_TTL_MS;
  return Date.now() - (e.at || 0) < ttl;
}

async function fetchGeonodeCandidates(pages = 10) {
  const found = new Set();
  for (let page = 1; page <= pages; page++) {
    try {
      const res = await fetch(
        `https://proxylist.geonode.com/api/proxy-list?limit=500&page=${page}&sort_by=lastChecked&sort_type=desc`,
        { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) }
      );
      if (!res.ok) break;
      const j = await res.json();
      const rows = Array.isArray(j?.data) ? j.data : [];
      for (const r of rows) {
        if (!r?.ip || !r?.port) continue;
        const protos = Array.isArray(r.protocols) ? r.protocols : ["http"];
        const proto = protos.includes("socks5") ? "socks5" : (protos.includes("https") ? "https" : protos.includes("http") ? "http" : null);
        if (proto) found.add(`${proto}://${r.ip}:${r.port}`);
      }
      if (rows.length === 0) break;
    } catch { break; }
  }
  return Array.from(found);
}

async function fetchFlamingoCandidates(pages = 10) {
  const found = new Set();
  const re = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{2,5}/g;
  for (let page = 1; page <= pages; page++) {
    try {
      const res = await fetch(
        `https://flamingoproxies.com/free-proxies?q=&protocol=&anonymity=&per_page=250&page=${page}`,
        { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(7000) }
      );
      if (!res.ok) break;
      const ips = (await res.text()).match(re) || [];
      const before = found.size;
      for (const ip of ips) found.add(`http://${ip}`);
      if (found.size === before) break;
    } catch { break; }
  }
  return Array.from(found);
}

export function normalizeCandidateLine(line, feedUrl = "") {
  const raw = String(line || "").trim().split(/\s+/)[0];
  if (!raw || raw.startsWith("#")) return null;
  if (/^socks4:\/\//i.test(raw)) return null;
  const defaultProto = feedUrl.toLowerCase().includes("socks5") ? "socks5" : "http";
  const parsed = parseProxyParts(/^[a-z0-9]+:\/\//i.test(raw) ? raw : `${defaultProto}://${raw}`);
  if (!parsed || isForbiddenProxyHost(parsed.host)) return null;
  return parsed.proxyUrl;
}

export async function fetchFeedCandidates(target = 50, maxScan = 1500, customFeeds = []) {
  const seen = new Set();
  const tier1 = [];
  const tier2 = [];
  const tier3 = [];
  const numericMax = Math.max(50, Math.min(Number(maxScan) || 5000, 250000));
  const candidateLimit = Math.max(numericMax, (Number(target) || 50) * 30);
  const customList = (Array.isArray(customFeeds) ? customFeeds : []).filter((u) => typeof u === "string" && u.startsWith("http"));

  const addUnique = (arr, u) => {
    if (u && !seen.has(u) && !isCool(u)) {
      seen.add(u);
      arr.push(u);
      return true;
    }
    return false;
  };

  const scraperResults = await Promise.allSettled([
    fetchGeonodeCandidates(10),
    fetchFlamingoCandidates(10),
  ]);
  for (const r of scraperResults) {
    if (r.status === "fulfilled" && Array.isArray(r.value)) {
      for (const raw of r.value) addUnique(tier1, normalizeCandidateLine(raw));
    }
  }

  const allFeedUrls = [...customList, ...HARVEST_FEEDS];
  await Promise.allSettled(
    allFeedUrls.map(async (url) => {
      try {
        const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(5000) });
        if (!res.ok) return;
        const lines = (await res.text()).split("\n");
        const isCustom = customList.includes(url);
        const isTier1 = isCustom || /proxyscrape|proxifly.*https|monosans|vakhov|roosterkid|prxchk|yakumo|Zaeem20/i.test(url);
        const isTier3 = /MuRongPIG|ErcinDedeoglu.*socks5/i.test(url);
        const bucket = isTier1 ? tier1 : isTier3 ? tier3 : tier2;
        const cap = isCustom ? 25000 : isTier1 ? 3000 : isTier3 ? 800 : 2000;
        let cnt = 0;
        for (const line of lines) {
          if (addUnique(bucket, normalizeCandidateLine(line, url))) {
            cnt++;
            if (cnt >= cap) break;
          }
        }
      } catch {}
    })
  );

  for (const localFile of ["/home/ubuntu/hunter_residential_fresh.txt", "/home/ubuntu/ghost_resi_fresh.txt", "/home/ubuntu/resi100_verified.txt"]) {
    try {
      if (fs.existsSync(localFile)) {
        const lines = fs.readFileSync(localFile, "utf8").split(/\r?\n/);
        for (const ln of lines.slice(0, 250)) addUnique(tier2, normalizeCandidateLine(ln));
      }
    } catch {}
  }

  const shuffle = (arr) => arr.sort(() => Math.random() - 0.5);
  return [...shuffle(tier1), ...shuffle(tier2), ...shuffle(tier3)].slice(0, candidateLimit);
}

export function isHarvestManagedPool(pool) {
  if (!pool) return false;
  if (PINNED_POOL_IDS.has(pool.id)) return false;
  const n = String(pool.name || "");
  return (
    pool.harvestedBy === "proxy-harvest" ||
    n.startsWith("9r-") ||
    n.startsWith("Resi-") ||
    n.startsWith("free-") ||
    n.startsWith("harvest-") ||
    n.startsWith("seren-") ||
    n.startsWith("FreeProxy-") ||
    n.startsWith("Proxy-cron-") ||
    pool.resiManager === true
  );
}

export function computeSevenDayLifecycle(pool = null, nowMs = Date.now()) {
  const firstMs = Date.parse(pool?.firstVerifiedAt || pool?.createdAt || "") || nowMs;
  const expiresMs = Date.parse(pool?.expiresAt || "") || (firstMs + SEVEN_DAY_TTL_MS);
  const ageHours = Math.max(0, Math.round(((nowMs - firstMs) / 3600000) * 10) / 10);
  const remainingDays = Math.max(0, Math.round(((expiresMs - nowMs) / 86400000) * 10) / 10);
  return {
    firstVerifiedAt: new Date(firstMs).toISOString(),
    expiresAt: new Date(expiresMs).toISOString(),
    ageHours,
    remainingDays,
    expired: nowMs > expiresMs,
  };
}

function isLocalBaseUrl(u) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(String(u || ""));
}

async function ensureWarpPoolVerified({
  pools = [],
  updateProxyPool = null,
  createProxyPool = null,
  timeoutMs = 5000,
}) {
  const existing = (pools || []).find((p) => p?.id === "warp-local-40000") || null;
  let warpPool = existing || {
    id: "warp-local-40000",
    name: "WARP Local (pinned)",
    proxyUrl: "socks5://127.0.0.1:40000",
    type: "socks5",
    latencyMs: 50,
  };

  let wProbe = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      wProbe = await probeOnce(
        warpPool.proxyUrl || "socks5://127.0.0.1:40000",
        Math.max(timeoutMs, 7500),
        WARP_TRACE_ENDPOINTS[attempt % WARP_TRACE_ENDPOINTS.length]
      );
      if (wProbe?.ok && (wProbe?.warp === "on" || wProbe?.warp === "plus")) break;
    } catch (err) {
      wProbe = { ok: false, reason: err?.message || "WARP probe failed" };
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1000));
  }

  let warpFlagged = false;
  let warpFlagStatus = null;
  if (wProbe?.ok && (wProbe?.warp === "on" || wProbe?.warp === "plus")) {
    try {
      const wAgent = createProbeAgent(warpPool.proxyUrl || "socks5://127.0.0.1:40000", 6000);
      const resFlag = await undiciFetch("https://opencode.ai/zen/v1/models", {
        method: "GET",
        dispatcher: wAgent,
        signal: AbortSignal.timeout(6500),
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      warpFlagStatus = resFlag.status;
      if (resFlag.status === 403 || resFlag.status === 429) warpFlagged = true;
      await wAgent.close?.().catch(() => {});
    } catch {}
  }

  const warpLive = Boolean(wProbe?.ok && (wProbe?.warp === "on" || wProbe?.warp === "plus") && !warpFlagged);
  const nowIso = new Date().toISOString();
  const failReason = !wProbe?.ok
    ? (wProbe?.reason || "Cloudflare WARP tunnel is offline or unreachable")
    : warpFlagged
      ? `Cloudflare WARP egress IP ${wProbe?.egressIp || ""} is flagged (HTTP ${warpFlagStatus})`
      : `Cloudflare WARP trace returned warp=${wProbe?.warp || "off"} (expected on/plus)`;

  if (warpLive) {
    warpPool = {
      ...warpPool,
      isActive: true,
      testStatus: "active",
      egressIp: wProbe.egressIp || warpPool.egressIp || null,
      loc: wProbe.loc || warpPool.loc || null,
      countryCode: wProbe.loc || warpPool.countryCode || warpPool.loc || null,
      latencyMs: wProbe.elapsedMs || warpPool.latencyMs || 50,
      lastError: null,
      lastTestedAt: nowIso,
    };
    if (existing && typeof updateProxyPool === "function") {
      await updateProxyPool("warp-local-40000", {
        isActive: true,
        testStatus: "active",
        egressIp: warpPool.egressIp,
        loc: warpPool.loc,
        countryCode: warpPool.countryCode,
        latencyMs: warpPool.latencyMs,
        lastError: null,
        lastTestedAt: nowIso,
      }).catch(() => {});
    } else if (!existing && typeof createProxyPool === "function") {
      await createProxyPool({
        id: "warp-local-40000",
        name: "WARP Local (pinned)",
        proxyUrl: "socks5://127.0.0.1:40000",
        type: "socks5",
        strictProxy: false,
        noProxy: "127.0.0.1,localhost",
        source: "local-warp",
        notes: "pinned WARP transport - never prune",
        isActive: true,
        testStatus: "active",
        egressIp: warpPool.egressIp,
        loc: warpPool.loc,
        countryCode: warpPool.countryCode,
        latencyMs: warpPool.latencyMs,
        lastError: null,
        lastTestedAt: nowIso,
      }).catch(() => {});
    }
  } else if (existing && typeof updateProxyPool === "function") {
    await updateProxyPool("warp-local-40000", {
      isActive: false,
      testStatus: "error",
      lastError: failReason,
      lastTestedAt: nowIso,
    }).catch(() => {});
    warpPool = { ...warpPool, isActive: false, testStatus: "error", lastError: failReason };
  }

  return {
    warpPool,
    warpLive,
    warpEgressIp: warpLive ? (wProbe?.egressIp || null) : null,
    warpLoc: warpLive ? (wProbe?.loc || null) : null,
    warpLatencyMs: warpLive ? (wProbe?.elapsedMs || null) : null,
    reason: warpLive ? null : failReason,
  };
}

function buildExternalStrategyContext({
  conns = [],
  nodes = [],
  knownProviders = [],
  noAuthProviders = [],
  localProviders = [],
  aliasToId = {},
  settings = null,
  targetProvider = null,
}) {
  const canonicalize = (rawId) => {
    const id = String(rawId || "").trim();
    if (!id) return "";
    return aliasToId?.[id] || id;
  };

  const canonicalTarget = targetProvider ? canonicalize(targetProvider) : null;

  const nodeBaseUrlByProvider = new Map();
  for (const n of nodes || []) {
    const bUrl = n?.baseUrl || n?.data?.baseUrl || "";
    if (n?.id && bUrl) nodeBaseUrlByProvider.set(n.id, String(bUrl));
  }

  const localSet = new Set([...LOCAL_ONLY_PROVIDER_IDS, ...(localProviders || [])]);
  const searxUrl = process.env.SEARXNG_URL || "";
  if (!searxUrl || isLocalBaseUrl(searxUrl)) {
    localSet.add("searxng");
  }

  const isLocalProviderId = (provId) => {
    if (!provId) return true;
    const cId = canonicalize(provId);
    if (localSet.has(provId) || localSet.has(cId)) return true;
    const u = String(nodeBaseUrlByProvider.get(provId) || nodeBaseUrlByProvider.get(cId) || "");
    if (!u) return false;
    if (/:(20130|20131|20132|20188)\b/.test(u)) return false;
    return isLocalBaseUrl(u);
  };

  const byProv = new Map();
  const localStrategyIds = new Set();
  let skippedLocalConnections = 0;

  for (const c of conns || []) {
    if (!c || c.isActive === false || c.isActive === 0) continue;
    const rawProv = String(c.provider || "").trim();
    const provId = canonicalize(rawProv);
    const bUrl = String(
      c?.providerSpecificData?.baseUrl ||
      c?.baseUrl ||
      nodeBaseUrlByProvider.get(rawProv) ||
      nodeBaseUrlByProvider.get(provId) ||
      ""
    );
    const isLoopbackRelay = /:(20130|20131|20132|20188)\b/.test(bUrl);
    const isLocalConn = isLocalProviderId(rawProv) || (!isLoopbackRelay && isLocalBaseUrl(bUrl));
    if (isLocalConn) {
      if (rawProv) localStrategyIds.add(rawProv);
      if (provId) localStrategyIds.add(provId);
      if (!canonicalTarget || provId === canonicalTarget || rawProv === targetProvider) {
        skippedLocalConnections += 1;
      }
      continue;
    }
    if (canonicalTarget && provId !== canonicalTarget && rawProv !== targetProvider) continue;
    if (!byProv.has(provId)) byProv.set(provId, []);
    byProv.get(provId).push(c);
  }

  const strategySet = new Set();
  if (canonicalTarget) {
    if (!isLocalProviderId(canonicalTarget)) {
      strategySet.add(canonicalTarget);
    } else {
      localStrategyIds.add(canonicalTarget);
    }
  } else {
    for (const id of knownProviders || []) {
      const cid = canonicalize(id);
      if (cid && !isLocalProviderId(cid)) strategySet.add(cid);
      else if (cid) localStrategyIds.add(cid);
    }
    for (const n of nodes || []) {
      if (n?.id && !isLocalProviderId(n.id)) strategySet.add(n.id);
      else if (n?.id) localStrategyIds.add(n.id);
    }
    for (const prov of byProv.keys()) {
      if (!isLocalProviderId(prov)) strategySet.add(prov);
    }
    for (const prov of Object.keys(settings?.providerStrategies || {})) {
      const cid = canonicalize(prov);
      if (cid && !isLocalProviderId(cid)) strategySet.add(cid);
      else if (prov) localStrategyIds.add(prov);
    }
  }

  const noAuthSet = new Set(["opencode", "ovh", "venice", "gptme", "kilo-free", ...(noAuthProviders || [])]);
  const providers = Array.from(byProv.keys()).sort((a, b) => byProv.get(a).length - byProv.get(b).length);
  const strategyProviderIds = Array.from(strategySet).sort();

  return {
    byProv,
    providers,
    strategyProviderIds,
    localStrategyIds: Array.from(localStrategyIds),
    noAuthSet,
    skippedLocalConnections,
    canonicalTarget,
    isTargetLocalOnly: Boolean(canonicalTarget && isLocalProviderId(canonicalTarget)),
  };
}

async function applyConnectionBindings({
  assignments,
  bulkUpdateConnectionProxies = null,
  updateProviderConnection = null,
}) {
  if (!assignments.length) return 0;
  if (typeof bulkUpdateConnectionProxies === "function") {
    const res = await bulkUpdateConnectionProxies(assignments);
    return res?.updated ?? assignments.length;
  }
  if (typeof updateProviderConnection === "function") {
    let updated = 0;
    for (const u of assignments) {
      try {
        await updateProviderConnection(u.id, {
          providerSpecificData: u.psd,
          connectionProxyEnabled: u.connectionProxyEnabled !== false,
          proxyPoolId: u.proxyPoolId,
          connectionProxyPoolId: u.proxyPoolId,
          connectionProxyUrl: u.connectionProxyUrl,
          connectionNoProxy: u.connectionNoProxy,
        });
        updated += 1;
      } catch {}
    }
    return updated;
  }
  return 0;
}

const DEAD_TEST_STATUSES = new Set([
  "error",
  "dead",
  "failed",
  "timeout",
  "degraded",
  "auth_failed",
  "datacenter_blocked",
  "proxy_flagged",
  "invalid",
  "offline",
]);

function isStrictLivePool(p, { allowWarp = true } = {}) {
  if (!p || !p.id || !p.proxyUrl) return false;
  if (p.isActive !== true) return false;
  const st = String(p.testStatus || "").toLowerCase();
  if (st !== "active" && st !== "working") return false;
  if (DEAD_TEST_STATUSES.has(st)) return false;
  if ((Number(p.consecutiveFailures) || 0) > 0) return false;
  if (p.lastError) return false;
  if (p.proxyFlagged === true) return false;
  const isWarpPool = p.id === "warp-local-40000" || /^socks5h?:\/\/127\.0\.0\.1:40000/i.test(String(p.proxyUrl).trim());
  if (!isWarpPool || !allowWarp) {
    const netCls = String(p.networkClass || "").toLowerCase();
    if (netCls === "proxy_flagged" || netCls === "datacenter" || netCls === "blocked_region") return false;
    if (p.ipType === "datacenter" || p.isResidential === false) return false;
  }
  const parsed = parseProxyParts(p.proxyUrl);
  if (!parsed || isForbiddenProxyHost(parsed.host)) return false;
  return true;
}

function buildDeadProxyCleanupAssignments({
  conns = [],
  livePoolIds = new Set(),
  warpLive = false,
  targetProvider = null,
  canonicalize = (x) => x,
  assignedConnIds = new Set(),
}) {
  const cleanup = [];
  const canonicalTarget = targetProvider ? canonicalize(targetProvider) : null;
  for (const c of conns || []) {
    if (!c || assignedConnIds.has(c.id)) continue;
    const rawProv = String(c.provider || "").trim();
    const provId = canonicalize(rawProv);
    if (canonicalTarget && provId !== canonicalTarget && rawProv !== targetProvider) continue;
    const boundPoolId = String(c?.providerSpecificData?.proxyPoolId || c?.proxyPoolId || c?.connectionProxyPoolId || "").trim();
    const boundUrl = String(c?.providerSpecificData?.connectionProxyUrl || c?.connectionProxyUrl || "").trim();
    if (!boundPoolId && !boundUrl) continue;
    const isLiveBound = boundPoolId
      ? (boundPoolId === "warp-local-40000" ? warpLive : livePoolIds.has(boundPoolId))
      : false;
    if (isLiveBound) continue;
    const psd = { ...(c.providerSpecificData || {}) };
    psd.connectionProxyEnabled = false;
    psd.proxyPoolId = null;
    psd.connectionProxyPoolId = null;
    psd.connectionProxyUrl = "";
    cleanup.push({
      id: c.id,
      proxyPoolId: null,
      connectionProxyPoolId: null,
      connectionProxyEnabled: false,
      connectionProxyUrl: "",
      connectionNoProxy: psd.connectionNoProxy || "127.0.0.1,localhost,",
      psd,
    });
  }
  return cleanup;
}

async function syncProviderStrategiesSettings({
  settings,
  updateSettings,
  strategyProviderIds,
  localStrategyIds = [],
  providerPrimaryPoolMap,
  livePools = [],
  warpPool = null,
  warpLive = false,
  noAuthSet = new Set(),
  forcePinPool = false,
}) {
  if (typeof updateSettings !== "function") return 0;
  const validLiveIds = new Set(livePools.map((p) => p?.id).filter(Boolean));
  if (warpLive && warpPool?.id) validLiveIds.add(warpPool.id);
  const fallbackPoolId = livePools.length > 0 ? livePools[0].id : (warpLive ? warpPool?.id : null);

  const existing = { ...(settings?.providerStrategies || {}) };
  let cursor = 0;
  let updatedCount = 0;
  let scrubbedAny = false;

  for (const localId of localStrategyIds || []) {
    if (existing[localId]) {
      const cleaned = { ...existing[localId], proxyPoolId: "__none__", rotateStrategy: "none" };
      delete cleaned.proxyPoolIds;
      existing[localId] = cleaned;
      scrubbedAny = true;
    }
  }

  // Always scrub dead/unverified pool IDs from every existing strategy entry
  for (const [provId, cfg] of Object.entries(existing)) {
    if (!cfg || typeof cfg !== "object") continue;
    let changed = false;
    const next = { ...cfg };
    if (next.proxyPoolId && next.proxyPoolId !== "__none__" && !validLiveIds.has(next.proxyPoolId)) {
      next.proxyPoolId = fallbackPoolId || "__none__";
      if (!fallbackPoolId) next.rotateStrategy = "none";
      changed = true;
    }
    if (Array.isArray(next.proxyPoolIds)) {
      const kept = next.proxyPoolIds.filter((id) => validLiveIds.has(id));
      if (kept.length !== next.proxyPoolIds.length) {
        if (kept.length > 0) next.proxyPoolIds = kept;
        else delete next.proxyPoolIds;
        changed = true;
      }
    }
    if (changed) {
      existing[provId] = next;
      scrubbedAny = true;
    }
  }

  if (fallbackPoolId && strategyProviderIds.length > 0) {
    for (const provId of strategyProviderIds) {
      const prev = existing[provId] || {};
      let pickedPoolId = providerPrimaryPoolMap.get(provId) || null;
      if (pickedPoolId && !validLiveIds.has(pickedPoolId)) pickedPoolId = null;
      if (!pickedPoolId) {
        if (livePools.length > 0 && !forcePinPool) {
          pickedPoolId = livePools[cursor % livePools.length].id;
          cursor += 1;
        } else {
          pickedPoolId = fallbackPoolId;
        }
      }

      const nextEntry = {
        ...prev,
        proxyPoolId: pickedPoolId,
      };

      if (forcePinPool) {
        nextEntry.rotateStrategy = "none";
        delete nextEntry.proxyPoolIds;
      } else {
        if (livePools.length > 0) {
          nextEntry.proxyPoolIds = livePools.slice(0, 64).map((p) => p.id);
        } else {
          delete nextEntry.proxyPoolIds;
        }
        if (noAuthSet.has(provId)) {
          nextEntry.rotateStrategy = livePools.length >= 2 ? "round-robin" : "none";
        } else if (!nextEntry.rotateStrategy) {
          nextEntry.rotateStrategy = "none";
        }
      }

      existing[provId] = nextEntry;
      updatedCount += 1;
    }
  }

  if (updatedCount > 0 || scrubbedAny) {
    await updateSettings({ providerStrategies: existing });
  }
  return updatedCount;
}

export async function distributeHarvestedFairlyToProviders({
  getProxyPools,
  getProviderConnections,
  getProviderNodes = null,
  bulkUpdateConnectionProxies = null,
  updateProviderConnection = null,
  updateProxyPool = null,
  deleteProxyPools = null,
  createProxyPool = null,
  getSettings = null,
  updateSettings = null,
  knownProviders = [],
  noAuthProviders = [],
  localProviders = [],
  aliasToId = {},
  targetProvider = null,
  verifyLive = true,
  strictNoProxyFlag = null,
  allowWarpFallback = false,
}) {
  const strictMode = typeof strictNoProxyFlag === "boolean" ? strictNoProxyFlag : state.strictNoProxyFlag !== false;
  const canonicalize = (rawId) => {
    const s = String(rawId || "").trim();
    return aliasToId?.[s] || s;
  };
  const [pools, conns, nodes, settings] = await Promise.all([
    getProxyPools(),
    getProviderConnections().catch(() => []),
    typeof getProviderNodes === "function" ? getProviderNodes().catch(() => []) : Promise.resolve([]),
    typeof getSettings === "function" ? getSettings().catch(() => ({})) : Promise.resolve({}),
  ]);

  const ctx = buildExternalStrategyContext({
    conns,
    nodes,
    knownProviders,
    noAuthProviders,
    localProviders,
    aliasToId,
    settings,
    targetProvider,
  });

  if (ctx.isTargetLocalOnly) {
    return {
      ok: false,
      error: `Provider "${targetProvider}" is a local provider and cannot be bound to external proxies.`,
      updatedConnections: 0,
      totalExternalConnections: 0,
      skippedLocalConnections: ctx.skippedLocalConnections,
      distinctProxiesUsed: 0,
      liveVerifiedCount: 0,
      failedVerificationCount: 0,
      residentialBindings: 0,
      warpBindings: 0,
      warpLive: false,
      providerStrategiesUpdated: 0,
      connectionProvidersCovered: 0,
      providersCovered: 0,
      providerStats: {},
    };
  }

  const candidates = (pools || []).filter((p) => {
    if (!p?.proxyUrl || PINNED_POOL_IDS.has(p.id)) return false;
    if (p?.isActive !== true) return false;
    const st = String(p?.testStatus || "").toLowerCase();
    if (DEAD_TEST_STATUSES.has(st)) return false;
    if ((Number(p?.consecutiveFailures) || 0) >= 2) return false;
    if (!verifyLive && !isStrictLivePool(p)) return false;
    const parsed = parseProxyParts(p.proxyUrl);
    if (!parsed || isForbiddenProxyHost(parsed.host)) return false;
    const cc = String(p?.countryCode || p?.loc || "").toUpperCase();
    if (cc && BLOCKED_COUNTRY_CODES.has(cc)) return false;
    if (p?.proxyFlagged === true) return false;
    const netCls = String(p?.networkClass || "").toLowerCase();
    if (netCls === "proxy_flagged" || netCls === "blocked_region") return false;
    if (isCool(p.proxyUrl)) return false;
    if (strictMode) {
      if (netCls === "datacenter" || p?.isResidential === false || p?.ipType === "datacenter") return false;
      const isImportedUnknown = st === "unknown" && p?.ipType !== "datacenter";
      const isActiveResi = (st === "active" || st === "working") && p?.isResidential === true && p?.ipType !== "datacenter";
      if (!isActiveResi && !(verifyLive && isImportedUnknown)) return false;
    } else {
      const isActiveAny = st === "active" || st === "working";
      const isImportedUnknown = verifyLive && st === "unknown";
      if (!isActiveAny && !isImportedUnknown) return false;
    }
    return true;
  });

  const isCred = (p) => (p.sourceKind || classifySourceKind(p.proxyUrl)) === "credentialed";
  candidates.sort((a, b) =>
    ((Number(a.consecutiveFailures) || 0) === 0 ? 0 : 1) - ((Number(b.consecutiveFailures) || 0) === 0 ? 0 : 1) ||
    (isCred(a) ? 0 : 1) - (isCred(b) ? 0 : 1) ||
    (((a.latencyMs || 9999) <= 900 ? 0 : 1) - ((b.latencyMs || 9999) <= 900 ? 0 : 1)) ||
    ((a.isResidential === true ? 0 : 1) - (b.isResidential === true ? 0 : 1)) ||
    ((a.proxyFlagged ? 1 : 0) - (b.proxyFlagged ? 1 : 0)) ||
    ((Number(a.latencyMs) || 9999) - (Number(b.latencyMs) || 9999))
  );

  let clean = verifyLive
    ? []
    : candidates.filter((p) => (p.consecutiveFailures || 0) === 0 && (p.testStatus === "active" || p.testStatus === "working") && p.isActive === true);
  let failedVerificationCount = 0;

  const postCleanupFailedIds = [];
  if (verifyLive && candidates.length > 0) {
    const passedRaw = [];
    const deadPoolIds = [];
    const boundPoolIds = new Set((conns || []).map((c) => c?.providerSpecificData?.proxyPoolId).filter(Boolean));
    const nowIso = new Date().toISOString();
    const verifyCap = ctx.canonicalTarget ? 40 : 150;
    await runWithConcurrency(
      candidates,
      16,
      async (p) => {
        const tcp = await tcpPrecheck(p.proxyUrl, 5000);
        const r = tcp.ok
          ? await probeProxyMultiPass(p.proxyUrl, 2, 9500, { requireAllPasses: true, requireStaticEgress: false })
          : { ok: false, reason: "TCP connect timeout/refused" };
        if (r?.ok) {
          clearCooldownProxy(p.proxyUrl);
          passedRaw.push({ p, r });
        } else {
          failedVerificationCount += 1;
          recordCooldownProxies([{ url: p.proxyUrl, reason: r?.reason || "probe_failed" }]);
          const nextFails = (Number(p.consecutiveFailures) || 0) + 1;
          const isBound = boundPoolIds.has(p.id);
          const hardDead = r?.authFailed || nextFails >= 2 || /TCP connect|ECONNREFUSED|ENOTFOUND|Invalid/i.test(String(r?.reason || ""));
          if (!r?.rateLimited && typeof deleteProxyPools === "function") {
            if (!isBound && hardDead) {
              deadPoolIds.push(p.id);
            } else {
              postCleanupFailedIds.push(p.id);
            }
          }
          if ((isBound || r?.rateLimited || !hardDead || typeof deleteProxyPools !== "function") && typeof updateProxyPool === "function") {
            await updateProxyPool(p.id, {
              isActive: false,
              testStatus: r?.rateLimited ? "degraded" : "error",
              lastError: r?.reason || "Failed live proxy verification",
              consecutiveFailures: nextFails,
              consecutiveOk: 0,
              lastTestedAt: nowIso,
            }).catch(() => {});
          }
        }
      },
      () => passedRaw.length >= verifyCap
    );
    if (deadPoolIds.length > 0 && typeof deleteProxyPools === "function") {
      await deleteProxyPools(deadPoolIds).catch(() => {});
    }
    const needAsn = passedRaw.filter(
      (x) =>
        x.p.isResidential !== true ||
        x.p.proxyFlagged == null ||
        x.p.testStatus === "unknown" ||
        x.p.testStatus === "datacenter_blocked" ||
        x.p.testStatus === "proxy_flagged" ||
        !x.p.asn
    );
    let asnMap = {};
    if (needAsn.length > 0) {
      const ips = Array.from(new Set(needAsn.flatMap((x) => [x.r.ingressIp, x.r.egressIp]).filter(Boolean)));
      asnMap = ips.length ? await lookupAsnBatch(ips).catch(() => ({})) : {};
    }
    const liveVerified = [];
    for (const { p, r } of passedRaw) {
      let patchExtra = {};
      const inInfo = asnMap[r.ingressIp] || (p.asn ? { isp: p.isp, as: p.asn, countryCode: p.countryCode, hosting: p.ipType === "datacenter", proxy: Boolean(p.proxyFlagged) } : {});
      const egInfo = asnMap[r.egressIp] || (p.asn ? { isp: p.isp, as: p.asn, countryCode: p.countryCode, hosting: p.ipType === "datacenter", proxy: Boolean(p.proxyFlagged) } : {});
      const hasAsnInfo = Boolean(egInfo?.isp || egInfo?.as || inInfo?.isp || inInfo?.as);
      if (hasAsnInfo) {
        const inV = classifyAsnStrict(inInfo, { strictNoProxyFlag: strictMode });
        const egV = classifyAsnStrict(egInfo, { strictNoProxyFlag: strictMode });
        if (!inV.ok || !egV.ok) {
          const badV = !egV.ok ? egV : inV;
          if (typeof updateProxyPool === "function") {
            await updateProxyPool(p.id, {
              isActive: false,
              testStatus: badV.networkClass === "proxy_flagged" ? "proxy_flagged" : "datacenter_blocked",
              isResidential: Boolean(egV.isResidential && inV.isResidential),
              ipType: (inV.ipType === "datacenter" || egV.ipType === "datacenter") ? "datacenter" : egV.ipType,
              networkClass: egV.networkClass || inV.networkClass,
              proxyFlagged: Boolean(egV.proxyFlagged || inV.proxyFlagged),
              lastError: badV.reason || "Blocked by Anti-429 / strict residential policy",
              lastTestedAt: nowIso,
            }).catch(() => {});
          }
          continue;
        }
        const isResiNow = Boolean(egV.isResidential && inV.isResidential);
        const ipTypeNow = (inV.ipType === "datacenter" || egV.ipType === "datacenter") ? "datacenter" : "residential";
        patchExtra = {
          country: egInfo.country || p.country || null,
          countryCode: egInfo.countryCode || r.loc || p.countryCode || null,
          loc: egInfo.countryCode || r.loc || p.loc || null,
          city: egInfo.city || p.city || null,
          isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : (p.isp || null),
          asn: egInfo.as || p.asn || null,
          networkClass: egV.ipType === "unverified" ? (p.networkClass || "residential") : egV.networkClass,
          ipType: ipTypeNow,
          isResidential: isResiNow,
          proxyFlagged: Boolean(egV.proxyFlagged || inV.proxyFlagged || p.proxyFlagged),
        };
      } else if (strictMode && (p.ipType === "datacenter" || p.proxyFlagged === true || p.isResidential !== true)) {
        if (typeof updateProxyPool === "function") {
          await updateProxyPool(p.id, {
            isActive: false,
            testStatus: p.proxyFlagged ? "proxy_flagged" : (p.ipType === "datacenter" ? "datacenter_blocked" : "unverified"),
            lastError: "Blocked by strict Anti-429 / residential verification policy",
            lastTestedAt: nowIso,
          }).catch(() => {});
        }
        continue;
      }
      if (patchExtra.proxyFlagged === true || p.proxyFlagged === true) {
        continue;
      }
      const updatedPool = {
        ...p,
        ...patchExtra,
        isActive: true,
        testStatus: "active",
        latencyMs: r.latencyMs || p.latencyMs || 500,
        jitterMs: r.jitterMs ?? p.jitterMs ?? 0,
        egressIp: r.egressIp || p.egressIp || null,
        ingressIp: r.ingressIp || p.ingressIp || null,
        lastTestedAt: nowIso,
        lastError: null,
        consecutiveFailures: 0,
      };
      liveVerified.push(updatedPool);
      if (typeof updateProxyPool === "function") {
        await updateProxyPool(p.id, {
          ...patchExtra,
          isActive: true,
          testStatus: "active",
          lastError: null,
          latencyMs: updatedPool.latencyMs,
          jitterMs: updatedPool.jitterMs,
          egressIp: updatedPool.egressIp,
          ingressIp: updatedPool.ingressIp,
          consecutiveFailures: 0,
          lastTestedAt: nowIso,
        }).catch(() => {});
      }
    }
    clean = liveVerified;
    syncHarvestedToResidentialFiles(await getProxyPools().catch(() => liveVerified), { strictNoProxyFlag: strictMode });
    await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
  }

  clean = clean.filter((p) =>
    p &&
    p.proxyFlagged !== true &&
    p.isResidential === true &&
    p.ipType !== "datacenter" &&
    (Number(p.latencyMs) || 9999) <= 4500 &&
    (Number(p.consecutiveFailures) || 0) === 0
  );
  const fastClean = clean.filter((p) => (Number(p.latencyMs) || 9999) <= 1000);
  if (fastClean.length >= 16) {
    clean = fastClean;
  }
  clean.sort((a, b) =>
    (isCred(a) ? 0 : 1) - (isCred(b) ? 0 : 1) ||
    (((a.latencyMs || 9999) <= 650 ? 0 : 1) - ((b.latencyMs || 9999) <= 650 ? 0 : 1)) ||
    ((a.isResidential === true ? 0 : 1) - (b.isResidential === true ? 0 : 1)) ||
    ((a.proxyFlagged ? 1 : 0) - (b.proxyFlagged ? 1 : 0)) ||
    ((a.latencyMs || 9999) - (b.latencyMs || 9999))
  );

  const hasWarpPreferred = (ctx.providers || []).some((p) => WARP_PREFERRED_PROVIDERS.has(p));
  const warpInfo = (allowWarpFallback || hasWarpPreferred)
    ? await ensureWarpPoolVerified({ pools, updateProxyPool, createProxyPool, timeoutMs: 5000 })
    : { warpPool: null, warpLive: false, warpEgressIp: null, warpLoc: null, warpLatencyMs: null };

  const { byProv, providers, strategyProviderIds, localStrategyIds, noAuthSet, skippedLocalConnections } = ctx;

  const assignments = [];
  const providerStats = {};
  const providerPrimaryPoolMap = new Map();
  const K = clean.length;
  const totalExternalConns = providers.reduce((sum, p) => sum + byProv.get(p).length, 0);
  const MAX_CONNS_PER_RESI = K > 0 ? Math.max(25, Math.ceil(totalExternalConns / K)) : 25;
  const resiUsedCounts = new Array(K).fill(0);
  let resiCursor = 0;
  let residentialBindings = 0;
  let warpBindings = 0;

  if ((K > 0 || (allowWarpFallback && warpInfo.warpLive)) && providers.length > 0) {
    const maxLen = Math.max(...providers.map((p) => byProv.get(p).length));
    const provMeta = new Map(providers.map((p) => [p, { urls: new Set(), minLat: Infinity, maxLat: 0, resiCount: 0, warpCount: 0 }]));

    for (let wave = 0; wave < maxLen; wave++) {
      for (const prov of providers) {
        const list = byProv.get(prov);
        if (wave >= list.length) continue;
        const conn = list[wave];
        let picked = null;
        const meta = provMeta.get(prov);
        if (WARP_PREFERRED_PROVIDERS.has(prov) && warpInfo.warpLive && warpInfo.warpPool) {
          picked = warpInfo.warpPool;
          meta.warpCount += 1;
          warpBindings += 1;
        } else {
          for (let tries = 0; tries < K; tries++) {
            const idx = (resiCursor + tries) % K;
            if (resiUsedCounts[idx] < MAX_CONNS_PER_RESI) {
              picked = clean[idx];
              resiUsedCounts[idx] += 1;
              resiCursor = (idx + 1) % K;
              break;
            }
          }
        }
        if (!picked) {
          if (allowWarpFallback && warpInfo.warpLive && warpInfo.warpPool) {
            picked = warpInfo.warpPool;
            meta.warpCount += 1;
            warpBindings += 1;
          } else if (K > 0) {
            picked = clean[(wave + providers.indexOf(prov)) % K];
            meta.resiCount += 1;
            residentialBindings += 1;
          }
        } else {
          meta.resiCount += 1;
          residentialBindings += 1;
        }
        if (!picked) continue;
        if (!providerPrimaryPoolMap.has(prov)) {
          providerPrimaryPoolMap.set(prov, picked.id);
        }
        assignments.push({
          id: conn.id,
          proxyPoolId: picked.id,
          connectionProxyPoolId: picked.id,
          connectionProxyEnabled: true,
          connectionProxyUrl: picked.proxyUrl,
          connectionNoProxy: "127.0.0.1,localhost,",
          psd: {
            ...(conn.providerSpecificData || {}),
            connectionProxyEnabled: true,
            proxyPoolId: picked.id,
            connectionProxyPoolId: picked.id,
            connectionProxyUrl: picked.proxyUrl,
            connectionNoProxy: "127.0.0.1,localhost,",
          },
        });
        meta.urls.add(picked.proxyUrl);
        const l = picked.latencyMs;
        if (Number.isFinite(l) && l > 0) {
          meta.minLat = Math.min(meta.minLat, l);
          meta.maxLat = Math.max(meta.maxLat, l);
        }
      }
    }

    for (const prov of providers) {
      const m = provMeta.get(prov);
      providerStats[prov] = {
        connections: byProv.get(prov).length,
        distinctProxies: m.urls.size,
        residentialBindings: m.resiCount,
        warpOverflowBindings: m.warpCount,
        minLatencyMs: Number.isFinite(m.minLat) ? m.minLat : null,
        maxLatencyMs: m.maxLat || null,
      };
    }
  }

  const livePoolIdSet = new Set(
    verifyLive
      ? clean.map((p) => p.id)
      : (pools || []).filter(isStrictLivePool).map((p) => p.id).concat(clean.map((p) => p.id))
  );
  if (warpInfo.warpLive && warpInfo.warpPool?.id) {
    livePoolIdSet.add(warpInfo.warpPool.id);
  }
  const deadCleanup = buildDeadProxyCleanupAssignments({
    conns,
    livePoolIds: livePoolIdSet,
    warpLive: warpInfo.warpLive,
    targetProvider,
    canonicalize,
    assignedConnIds: new Set(assignments.map((a) => a.id)),
  });

  const updatedConnections = await applyConnectionBindings({
    assignments,
    bulkUpdateConnectionProxies,
    updateProviderConnection,
  });
  if (deadCleanup.length > 0) {
    await applyConnectionBindings({
      assignments: deadCleanup,
      bulkUpdateConnectionProxies,
      updateProviderConnection,
    }).catch(() => {});
  }
  if (postCleanupFailedIds.length > 0 && typeof deleteProxyPools === "function") {
    const latestConns = await getProviderConnections().catch(() => conns);
    const stillBoundNow = new Set(
      (latestConns || [])
        .filter((c) => c?.isActive !== false)
        .map((c) => c?.providerSpecificData?.proxyPoolId)
        .filter(Boolean)
    );
    const purgeIds = Array.from(new Set(postCleanupFailedIds)).filter(
      (id) => !stillBoundNow.has(id) && !PINNED_POOL_IDS.has(id)
    );
    if (purgeIds.length > 0) {
      await deleteProxyPools(purgeIds).catch(() => {});
      syncHarvestedToResidentialFiles(await getProxyPools().catch(() => clean), { strictNoProxyFlag: strictMode });
      await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
    }
  }

  const providerStrategiesUpdated = await syncProviderStrategiesSettings({
    settings,
    updateSettings,
    strategyProviderIds,
    localStrategyIds,
    providerPrimaryPoolMap,
    livePools: clean,
    warpPool: warpInfo.warpPool,
    warpLive: Boolean((allowWarpFallback || hasWarpPreferred) && warpInfo.warpLive),
    noAuthSet,
    forcePinPool: false,
  });

  const coveredSet = new Set(Object.keys(providerStats));
  if (providerStrategiesUpdated > 0) {
    for (const id of strategyProviderIds) coveredSet.add(id);
  }

  return {
    ok: K > 0 || Boolean(allowWarpFallback && warpInfo.warpLive),
    updatedConnections,
    cleanedDeadBindings: deadCleanup.length,
    totalExternalConnections: providers.reduce((s, p) => s + byProv.get(p).length, 0),
    skippedLocalConnections,
    distinctProxiesUsed: clean.length,
    liveVerifiedCount: clean.length,
    failedVerificationCount,
    residentialBindings,
    warpBindings,
    warpLive: warpInfo.warpLive,
    warpEgressIp: warpInfo.warpEgressIp,
    warpLoc: warpInfo.warpLoc,
    warpLatencyMs: warpInfo.warpLatencyMs,
    providerStrategiesUpdated,
    connectionProvidersCovered: Object.keys(providerStats).length,
    providersCovered: coveredSet.size,
    providerStats,
    groupProxyPoolsCreated: 0,
  };
}

export async function bindLiveWarpToProviders({
  getProxyPools,
  getProviderConnections,
  getProviderNodes = null,
  bulkUpdateConnectionProxies = null,
  updateProviderConnection = null,
  updateProxyPool = null,
  createProxyPool = null,
  getSettings = null,
  updateSettings = null,
  knownProviders = [],
  noAuthProviders = [],
  localProviders = [],
  aliasToId = {},
  targetProvider = null,
  timeoutMs = 5000,
}) {
  const canonicalize = (rawId) => {
    const s = String(rawId || "").trim();
    return aliasToId?.[s] || s;
  };
  const [pools, conns, nodes, settings] = await Promise.all([
    getProxyPools().catch(() => []),
    getProviderConnections().catch(() => []),
    typeof getProviderNodes === "function" ? getProviderNodes().catch(() => []) : Promise.resolve([]),
    typeof getSettings === "function" ? getSettings().catch(() => ({})) : Promise.resolve({}),
  ]);

  const ctx = buildExternalStrategyContext({
    conns,
    nodes,
    knownProviders,
    noAuthProviders,
    localProviders,
    aliasToId,
    settings,
    targetProvider,
  });

  if (ctx.isTargetLocalOnly) {
    return {
      ok: false,
      warpLive: false,
      error: `Provider "${targetProvider}" is a local provider and does not route through WARP.`,
      updatedConnections: 0,
      providersCovered: 0,
      providerStrategiesUpdated: 0,
    };
  }

  const warpInfo = await ensureWarpPoolVerified({ pools, updateProxyPool, createProxyPool, timeoutMs });
  if (!warpInfo.warpLive) {
    return {
      ok: false,
      warpLive: false,
      error: warpInfo.reason || "Cloudflare WARP proxy (socks5://127.0.0.1:40000) is offline or failed live egress verification.",
      updatedConnections: 0,
      providersCovered: 0,
      providerStrategiesUpdated: 0,
    };
  }

  const { byProv, providers, strategyProviderIds, localStrategyIds, noAuthSet, skippedLocalConnections } = ctx;

  const assignments = [];
  const providerStats = {};
  const providerPrimaryPoolMap = new Map();

  for (const prov of providers) {
    const list = byProv.get(prov);
    providerPrimaryPoolMap.set(prov, warpInfo.warpPool.id);
    for (const conn of list) {
      assignments.push({
        id: conn.id,
        proxyPoolId: warpInfo.warpPool.id,
        connectionProxyPoolId: warpInfo.warpPool.id,
        connectionProxyEnabled: true,
        connectionProxyUrl: warpInfo.warpPool.proxyUrl,
        connectionNoProxy: "127.0.0.1,localhost,",
        psd: {
          ...(conn.providerSpecificData || {}),
          connectionProxyEnabled: true,
          proxyPoolId: warpInfo.warpPool.id,
          connectionProxyPoolId: warpInfo.warpPool.id,
          connectionProxyUrl: warpInfo.warpPool.proxyUrl,
          connectionNoProxy: "127.0.0.1,localhost,",
        },
      });
    }
    providerStats[prov] = {
      connections: list.length,
      distinctProxies: 1,
      residentialBindings: 0,
      warpOverflowBindings: list.length,
      minLatencyMs: warpInfo.warpLatencyMs,
      maxLatencyMs: warpInfo.warpLatencyMs,
    };
  }

  const livePoolIdSet = new Set(
    (pools || [])
      .filter((p) => isStrictLivePool(p, { allowWarp: true }))
      .map((p) => p.id)
      .concat([warpInfo.warpPool.id])
  );
  const deadCleanup = buildDeadProxyCleanupAssignments({
    conns,
    livePoolIds: livePoolIdSet,
    warpLive: true,
    targetProvider,
    canonicalize,
    assignedConnIds: new Set(assignments.map((a) => a.id)),
  });

  const updatedConnections = await applyConnectionBindings({
    assignments,
    bulkUpdateConnectionProxies,
    updateProviderConnection,
  });
  if (deadCleanup.length > 0) {
    await applyConnectionBindings({
      assignments: deadCleanup,
      bulkUpdateConnectionProxies,
      updateProviderConnection,
    }).catch(() => {});
  }

  const providerStrategiesUpdated = await syncProviderStrategiesSettings({
    settings,
    updateSettings,
    strategyProviderIds,
    localStrategyIds,
    providerPrimaryPoolMap,
    livePools: [warpInfo.warpPool],
    warpPool: warpInfo.warpPool,
    warpLive: true,
    noAuthSet,
    forcePinPool: true,
  });

  const coveredSet = new Set(Object.keys(providerStats));
  if (providerStrategiesUpdated > 0) {
    for (const id of strategyProviderIds) coveredSet.add(id);
  }

  return {
    ok: true,
    warpLive: true,
    warpPoolId: warpInfo.warpPool.id,
    warpEgressIp: warpInfo.warpEgressIp,
    warpLoc: warpInfo.warpLoc,
    warpLatencyMs: warpInfo.warpLatencyMs,
    updatedConnections,
    cleanedDeadBindings: deadCleanup.length,
    totalExternalConnections: assignments.length,
    skippedLocalConnections,
    providerStrategiesUpdated,
    connectionProvidersCovered: Object.keys(providerStats).length,
    providersCovered: coveredSet.size,
    providerStats,
  };
}

export async function pruneAndVerifyHarvestedPools({
  getProxyPools,
  deleteProxyPools,
  updateProxyPool = null,
  getProviderConnections = null,
  strictNoProxyFlag = true,
  deleteDeadImmediate = false,
}) {
  const [pools, conns] = await Promise.all([
    getProxyPools().catch(() => []),
    typeof getProviderConnections === "function" ? getProviderConnections().catch(() => []) : Promise.resolve([]),
  ]);
  const boundIds = new Set((conns || []).map((c) => c?.providerSpecificData?.proxyPoolId).filter(Boolean));

  let deleted = 0;
  let kept = 0;
  let deadOrRateLimited = 0;
  let datacenterBlocked = 0;
  let expiredSevenDay = 0;
  const cooldownEntries = [];
  const livePools = [];
  const toDeleteIds = [];

  await runWithConcurrency(pools || [], 16, async (p) => {
    if (!p?.proxyUrl) return;
    if (PINNED_POOL_IDS.has(p.id)) {
      kept += 1;
      return;
    }
    const isBound = boundIds.has(p.id);
    const parsed = parseProxyParts(p.proxyUrl);
    if (!parsed || isForbiddenProxyHost(parsed.host)) {
      if (!isBound) {
        toDeleteIds.push(p.id);
        deleted += 1;
      }
      datacenterBlocked += 1;
      return;
    }

    const lc = computeSevenDayLifecycle(p);
    if (lc.expired && isHarvestManagedPool(p) && !isBound) {
      expiredSevenDay += 1;
    }

    const existingCc = String(p?.countryCode || p?.loc || "").toUpperCase();
    if (existingCc && BLOCKED_COUNTRY_CODES.has(existingCc)) {
      if (!isBound) {
        toDeleteIds.push(p.id);
        deleted += 1;
      } else if (typeof updateProxyPool === "function") {
        await updateProxyPool(p.id, { isActive: false, testStatus: "error", lastError: `Blocked AI region (${existingCc})` }).catch(() => {});
      }
      datacenterBlocked += 1;
      return;
    }

    let tcp = await tcpPrecheck(parsed.proxyUrl, 4500);
    if (!tcp.ok) {
      await new Promise((r) => setTimeout(r, 250));
      tcp = await tcpPrecheck(parsed.proxyUrl, 4500);
    }
    let probe = tcp.ok
      ? await probeProxyMultiPass(parsed.proxyUrl, 2, 9500, { requireAllPasses: false, requireStaticEgress: false })
      : { ok: false, verdict: "tcp_failed", reason: "TCP connect timeout/refused" };
    const aiVerified = probe.ok ? (p.aiVerified ?? null) : null;

    if (!probe.ok) {
      deadOrRateLimited += 1;
      cooldownEntries.push({ url: parsed.proxyUrl, reason: probe.reason || "dead_or_timeout" });
      const prevFails = Number.isFinite(Number(p.consecutiveFailures)) ? Number(p.consecutiveFailures) : 0;
      const nextFails = prevFails + 1;
      const totalFails = (Number.isFinite(Number(p.totalFailures)) ? Number(p.totalFailures) : prevFails) + 1;

      const hardDead = probe.authFailed || deleteDeadImmediate || nextFails >= 3 || /Invalid/i.test(String(probe.reason || ""));
      if (!isBound && hardDead && !probe.rateLimited) {
        toDeleteIds.push(p.id);
        deleted += 1;
        return;
      }
      if (!isBound && probe.rateLimited && nextFails >= 3) {
        toDeleteIds.push(p.id);
        deleted += 1;
        return;
      }

      if (typeof updateProxyPool === "function") {
        await updateProxyPool(p.id, {
          isActive: false,
          testStatus: probe.rateLimited ? "degraded" : "error",
          lastError: probe.reason,
          consecutiveFailures: nextFails,
          totalFailures: totalFails,
          consecutiveOk: 0,
          stabilityPct: Math.max(0, Math.round(((Number(p.consecutiveOk) || 1) / Math.max(1, (Number(p.consecutiveOk) || 1) + totalFails)) * 100)),
          lastTestedAt: new Date().toISOString(),
        }).catch(() => {});
      }
      kept += 1;
      return;
    }

    livePools.push({ pool: p, probe, parsed, isBound, lc });
  });

  const ips = Array.from(new Set(livePools.flatMap((x) => [x.probe.ingressIp, x.probe.egressIp]).filter(Boolean)));
  const asnMap = ips.length ? await lookupAsnBatch(ips) : {};

  for (const { pool, probe, parsed, isBound, lc } of livePools) {
    const inInfo = asnMap[probe.ingressIp] || {};
    const egInfo = asnMap[probe.egressIp] || {};
    const inVerdict = classifyAsnStrict(inInfo, { strictNoProxyFlag });
    const egVerdict = classifyAsnStrict(egInfo, { strictNoProxyFlag });
    const asnUnavailable = inVerdict.ipType === "unverified" || egVerdict.ipType === "unverified";
    if (asnUnavailable) {
      kept += 1;
      if (typeof updateProxyPool === "function") {
        await updateProxyPool(pool.id, {
          isActive: true,
          testStatus: "active",
          lastError: null,
          latencyMs: probe.latencyMs,
          jitterMs: probe.jitterMs,
          ingressIp: probe.ingressIp,
          egressIp: probe.egressIp,
          lastTestedAt: new Date().toISOString(),
        }).catch(() => {});
      }
      continue;
    }
    const blockedByStrict = !inVerdict.ok || !egVerdict.ok;

    if (blockedByStrict) {
      datacenterBlocked += 1;
      if (!isBound) {
        toDeleteIds.push(pool.id);
        deleted += 1;
      } else if (typeof updateProxyPool === "function") {
        await updateProxyPool(pool.id, {
          isActive: false,
          testStatus: egVerdict.networkClass === "proxy_flagged" ? "proxy_flagged" : "datacenter_blocked",
          lastError: !egVerdict.ok ? egVerdict.reason : inVerdict.reason,
          ipType: egVerdict.ipType,
          networkClass: egVerdict.networkClass,
          isResidential: false,
          lastTestedAt: new Date().toISOString(),
        }).catch(() => {});
      }
      continue;
    }

    kept += 1;
    clearCooldownProxy(parsed.proxyUrl);
    const nextOk = (Number.isFinite(Number(pool.consecutiveOk)) ? Number(pool.consecutiveOk) : 0) + 1;
    const totalFails = Number.isFinite(Number(pool.totalFailures)) ? Number(pool.totalFailures) : 0;
    if (typeof updateProxyPool === "function") {
      await updateProxyPool(pool.id, {
        isActive: true,
        testStatus: "active",
        lastError: null,
        latencyMs: probe.latencyMs,
        jitterMs: probe.jitterMs,
        ingressIp: probe.ingressIp,
        egressIp: probe.egressIp,
        loc: probe.loc || egInfo.countryCode || pool.loc || null,
        country: egInfo.country || pool.country || null,
        countryCode: egInfo.countryCode || probe.loc || pool.countryCode || null,
        city: egInfo.city || pool.city || null,
        isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : (pool.isp || null),
        asn: egInfo.as || pool.asn || null,
        networkClass: egVerdict.networkClass,
        ipType: egVerdict.ipType,
        isResidential: egVerdict.isResidential,
        proxyFlagged: Boolean(egVerdict.proxyFlagged || inVerdict.proxyFlagged),
        consecutiveOk: nextOk,
        consecutiveFailures: 0,
        stabilityPct: Math.round((nextOk / Math.max(1, nextOk + totalFails)) * 100),
        firstVerifiedAt: lc.firstVerifiedAt,
        expiresAt: lc.expiresAt,
        lastTestedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  }

  if (toDeleteIds.length > 0 && typeof deleteProxyPools === "function") {
    await deleteProxyPools(toDeleteIds).catch(() => {});
  }
  if (cooldownEntries.length) recordCooldownProxies(cooldownEntries);
  return { deleted, kept, deadOrRateLimited, datacenterBlocked, expiredSevenDay };
}

export function syncHarvestedToResidentialFiles(pools = [], options = {}) {
  try {
    const strictMode = typeof options?.strictNoProxyFlag === "boolean" ? options.strictNoProxyFlag : state.strictNoProxyFlag !== false;
    const activeResi = (pools || [])
      .filter((p) => {
        if (!p?.proxyUrl || PINNED_POOL_IDS.has(p.id)) return false;
        if (p?.isActive !== true) return false;
        if (p?.testStatus !== "active" && p?.testStatus !== "working") return false;
        if (Number(p?.consecutiveFailures) > 0) return false;
        if (p?.lastError) return false;
        if (strictMode && (p?.isResidential !== true || p?.ipType === "datacenter" || p?.proxyFlagged === true)) return false;
        const parsed = parseProxyParts(p.proxyUrl);
        if (!parsed || isForbiddenProxyHost(parsed.host)) return false;
        return true;
      })
      .sort((a, b) => ((a.isResidential === true ? 0 : 1) - (b.isResidential === true ? 0 : 1)) || ((a.proxyFlagged ? 1 : 0) - (b.proxyFlagged ? 1 : 0)) || ((a.latencyMs || 9999) - (b.latencyMs || 9999)))
      .slice(0, 10000)
      .map((p) => ({
        url: p.proxyUrl,
        maskedUrl: maskProxyUrl(p.proxyUrl),
        ingressIp: p.ingressIp || p.egressIp || null,
        egressIp: p.egressIp || null,
        latencyMs: p.latencyMs || 500,
        jitterMs: p.jitterMs || 0,
        country: p.country || p.loc || null,
        countryCode: p.countryCode || p.loc || null,
        isp: p.isp || null,
        asn: p.asn || null,
        networkClass: p.networkClass || "residential",
        isResidential: true,
        proxyFlagged: Boolean(p.proxyFlagged),
        verifiedAt: p.lastTestedAt || new Date().toISOString(),
      }));

    fs.mkdirSync(path.dirname(POOL_JSON_PATH), { recursive: true });
    fs.writeFileSync(
      POOL_JSON_PATH,
      JSON.stringify({ updatedAt: new Date().toISOString(), count: activeResi.length, nodes: activeResi }, null, 2)
    );

    try {
      const lines = ["socks5://127.0.0.1:40000", ...activeResi.map((n) => n.url)];
      fs.writeFileSync(ALIVE_TXT_PATH, lines.join("\n") + "\n");
    } catch {}

    return { count: activeResi.length };
  } catch (e) {
    return { error: String(e?.message || e) };
  }
}

export function loadHarvesterConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8") || "{}");
    }
  } catch {}
  return {};
}

export function saveHarvesterConfig(patch = {}) {
  try {
    const prev = loadHarvesterConfig();
    const next = {
      running: Boolean(patch.running ?? prev.running),
      loopIntervalMinutes: Number(patch.loopIntervalMinutes ?? prev.loopIntervalMinutes ?? 15) || 0,
      targetCount: Number(patch.targetCount ?? prev.targetCount ?? 15) || 15,
      maxCandidates: Number(patch.maxCandidates ?? prev.maxCandidates ?? 15000) || 15000,
      strictNoProxyFlag: patch.strictNoProxyFlag ?? prev.strictNoProxyFlag ?? true,
      customFeeds: Array.isArray(patch.customFeeds) ? patch.customFeeds : (prev.customFeeds || []),
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2));
    return next;
  } catch {
    return null;
  }
}

if (!global._nineHarvesterState) {
  const savedCfg = loadHarvesterConfig();
  global._nineHarvesterState = {
    running: false,
    loopIntervalMinutes: Number(savedCfg.loopIntervalMinutes) || 15,
    targetCount: Number(savedCfg.targetCount) || 15,
    maxCandidates: Number(savedCfg.maxCandidates) || 15000,
    strictNoProxyFlag: savedCfg.strictNoProxyFlag !== false,
    customFeeds: Array.isArray(savedCfg.customFeeds) ? savedCfg.customFeeds : [],
    timer: null,
    lastRunAt: null,
    lastAdded: 0,
    lastTested: 0,
    lastPruned: 0,
    lastDatacenterBlocked: 0,
    lastDistribute: null,
    avgLatencyMs: null,
    lastMessage: "Idle",
    history: [],
  };
}
export const state = global._nineHarvesterState;

export function isPythonHarvestActive() {
  try {
    const lockCandidates = [
      "/home/ubuntu/.aries-router/harvest_resi_8k.lock",
      "/tmp/harvest_resi_8k.lock",
    ];
    const lockStat = lockCandidates.map((p) => (fs.existsSync(p) ? fs.statSync(p) : null)).find(Boolean) || null;
    const statsStat = fs.existsSync("/home/ubuntu/proxy_harvest/out/farm_stats.json")
      ? fs.statSync("/home/ubuntu/proxy_harvest/out/farm_stats.json")
      : null;
    const logStat = fs.existsSync("/home/ubuntu/proxy_harvest/out/harvest_8k.log")
      ? fs.statSync("/home/ubuntu/proxy_harvest/out/harvest_8k.log")
      : null;
    const newestActivityMs = Math.max(lockStat?.mtimeMs || 0, logStat?.mtimeMs || 0);
    const doneAfterLock = lockStat && statsStat ? statsStat.mtimeMs >= lockStat.mtimeMs : false;
    if (lockStat && !doneAfterLock && Date.now() - newestActivityMs < 10 * 60 * 1000) {
      return true;
    }
    if (logStat && Date.now() - logStat.mtimeMs < 3 * 60 * 1000 && (!statsStat || logStat.mtimeMs > statsStat.mtimeMs)) {
      return true;
    }
  } catch {}
  return false;
}

export function resumeHarvesterScheduler() {
  const cfg = loadHarvesterConfig();
  if (cfg.running && Number(cfg.loopIntervalMinutes) > 0 && !state.timer) {
    state.running = true;
    state.loopIntervalMinutes = Number(cfg.loopIntervalMinutes);
    state.targetCount = Number(cfg.targetCount) || state.targetCount;
    state.maxCandidates = Number(cfg.maxCandidates) || state.maxCandidates;
    state.strictNoProxyFlag = cfg.strictNoProxyFlag !== false;
    state.customFeeds = Array.isArray(cfg.customFeeds) ? cfg.customFeeds : state.customFeeds;
    scheduleNextLoop();
  }
}

export function getHarvesterState() {
  return { ...state, cooldownCount: getCooldownSummary().count, _inCycle: undefined };
}

export function scheduleNextLoop() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.running && state.loopIntervalMinutes > 0) {
    state.timer = setInterval(() => {
      if (state.running) {
        executeHarvestCycle(
          state.targetCount,
          state.maxCandidates,
          state.customFeeds,
          state.strictNoProxyFlag !== false
        );
      }
    }, state.loopIntervalMinutes * 60 * 1000);
    if (typeof state.timer.unref === "function") state.timer.unref();
  }
}

export async function executeHarvestCycle(target = 15, maxScan = 15000, customFeeds = [], strictNoProxyFlag = true) {
  if (state._inCycle) return;
  if (isPythonHarvestActive()) {
    state.lastMessage = "Python deep-proxy-harvest active; skipping overlapping Node scan.";
    return;
  }
  state._inCycle = true;
  state.lastRunAt = new Date().toISOString();
  state.lastMessage = "Pruning dead proxies and re-verifying existing pools...";
  try {
    const models = await import("@/models");
    const pr = await pruneAndVerifyHarvestedPools({
      getProxyPools: models.getProxyPools,
      deleteProxyPools: models.deleteProxyPools,
      updateProxyPool: models.updateProxyPool,
      getProviderConnections: models.getProviderConnections,
      strictNoProxyFlag,
      deleteDeadImmediate: false,
    }).catch(() => ({ deleted: 0, kept: 0, datacenterBlocked: 0 }));
    state.lastPruned = pr.deleted || 0;

    const existingPools = await models.getProxyPools();
    const existingByUrl = new Map(existingPools.map((p) => [p.proxyUrl?.toLowerCase().trim(), p]).filter(([u]) => Boolean(u)));
    const activePoolsOnly = existingPools.filter((p) => p?.isActive === true && p?.testStatus !== "error");
    const existingUrls = new Set(activePoolsOnly.map((p) => p.proxyUrl?.toLowerCase().trim()).filter(Boolean));
    const existingEgressIps = new Set(activePoolsOnly.map((p) => p.egressIp?.toLowerCase().trim()).filter(Boolean));
    const existingIngressIps = new Set(activePoolsOnly.map((p) => p.ingressIp?.toLowerCase().trim()).filter(Boolean));
    const subnetCounts = new Map();
    for (const p of activePoolsOnly) {
      const sub = subnet24(p.egressIp);
      if (sub) subnetCounts.set(sub, (subnetCounts.get(sub) || 0) + 1);
    }

    const candidates = await fetchFeedCandidates(target, maxScan, customFeeds);
    const inactiveRetry = existingPools.filter((p) => p?.proxyUrl && !existingUrls.has(p.proxyUrl.toLowerCase().trim()) && !PINNED_POOL_IDS.has(p.id)).map((p) => p.proxyUrl);
    const unadded = Array.from(new Set([...inactiveRetry, ...candidates.filter((u) => !existingUrls.has(u.toLowerCase()))]));
    state.lastMessage = `Scanning ${unadded.length} candidates (pruned ${state.lastPruned} dead)...`;

    let addedCount = 0;
    let scannedCount = 0;
    let datacenterBlocked = pr.datacenterBlocked || 0;
    const addedSamples = [];
    const rateLimited = [];
    const CHUNK = 240;
    const cycleDeadline = Date.now() + (target > 200 ? 1500000 : 180000);

    for (let offset = 0; offset < unadded.length; offset += CHUNK) {
      if (!state.running && state.loopIntervalMinutes === 0) break;
      if (addedCount >= target || Date.now() >= cycleDeadline) break;

      const slice = unadded.slice(offset, offset + CHUNK);
      const passed = [];

      await runWithConcurrency(
        slice,
        CONCURRENCY_LIMIT,
        async (proxyUrl) => {
          if (!state.running && state.loopIntervalMinutes === 0) return;
          if (addedCount + passed.length >= target * 2) return;
          scannedCount += 1;
          const tcp = await tcpPrecheck(proxyUrl, TCP_PRECHECK_TIMEOUT_MS);
          if (!tcp.ok) return;
          let r = await probeProxyMultiPass(proxyUrl, 2, PROBE_TIMEOUT_MS, { requireAllPasses: true, requireStaticEgress: false });
          if (r?.ok) {
            const locCc = String(r.loc || "").toUpperCase();
            if (locCc && BLOCKED_COUNTRY_CODES.has(locCc)) {
              return;
            }
            r.aiVerified = true;
            passed.push(r);
          } else if (r?.rateLimited) {
            rateLimited.push({ url: proxyUrl, reason: r.reason || "HTTP 429" });
          } else if (r?.authFailed) {
            rateLimited.push({ url: proxyUrl, reason: r.reason || "HTTP 407", ttlMs: AUTH_COOLDOWN_TTL_MS });
          }
        },
        () => addedCount + passed.length >= target * 2 || Date.now() >= cycleDeadline || (!state.running && state.loopIntervalMinutes === 0)
      );

      if (passed.length > 0) {
        const ips = Array.from(new Set(passed.flatMap((r) => [r.ingressIp, r.egressIp]).filter(Boolean)));
        const asnMap = ips.length ? await lookupAsnBatch(ips) : {};
        passed.sort((a, b) => a.latencyMs - b.latencyMs || a.jitterMs - b.jitterMs);

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const expiresAt = new Date(nowMs + SEVEN_DAY_TTL_MS).toISOString();

        for (const r of passed) {
          if (addedCount >= target) break;
          const egressIp = r.egressIp ? String(r.egressIp).toLowerCase().trim() : null;
          const ingressIp = r.ingressIp ? String(r.ingressIp).toLowerCase().trim() : null;
          if (egressIp && existingEgressIps.has(egressIp)) continue;
          if (ingressIp && existingIngressIps.has(ingressIp)) continue;
          const sub = subnet24(r.egressIp);
          if (sub && (subnetCounts.get(sub) || 0) >= (target > 200 ? 25 : 6)) continue;

          const inInfo = asnMap[r.ingressIp] || {};
          const egInfo = asnMap[r.egressIp] || {};
          const inVerdict = classifyAsnStrict(inInfo, { strictNoProxyFlag });
          const egVerdict = classifyAsnStrict(egInfo, { strictNoProxyFlag });
          if (!inVerdict.ok || !egVerdict.ok) {
            datacenterBlocked += 1;
            continue;
          }

          if (egressIp) existingEgressIps.add(egressIp);
          if (ingressIp) existingIngressIps.add(ingressIp);
          if (sub) subnetCounts.set(sub, (subnetCounts.get(sub) || 0) + 1);

          const cc = egInfo.countryCode || r.loc || "XX";
          const isResiPool = Boolean(egVerdict.isResidential && inVerdict.isResidential);
          const ipTypePool = (inVerdict.ipType === "datacenter" || egVerdict.ipType === "datacenter") ? "datacenter" : egVerdict.ipType;
          const existingRow = existingByUrl.get(r.proxyUrl.toLowerCase().trim());
          if (existingRow) {
            await models.updateProxyPool(existingRow.id, {
              name: `${ipTypePool === "datacenter" ? "DC" : "Resi"}-${r.egressIp} [${cc}]`,
              isActive: true,
              testStatus: "active",
              lastError: null,
              ingressIp: r.ingressIp,
              egressIp: r.egressIp,
              countryCode: cc,
              loc: cc,
              country: egInfo.country || existingRow.country || null,
              city: egInfo.city || existingRow.city || null,
              isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : (existingRow.isp || null),
              asn: egInfo.as || existingRow.asn || null,
              isResidential: isResiPool,
              ipType: ipTypePool,
              networkClass: egVerdict.networkClass || (isResiPool ? "residential" : "datacenter"),
              proxyFlagged: Boolean(egVerdict.proxyFlagged || inVerdict.proxyFlagged),
              latencyMs: r.latencyMs,
              jitterMs: r.jitterMs,
              consecutiveFailures: 0,
              consecutiveOk: (Number(existingRow.consecutiveOk) || 0) + 1,
              lastTestedAt: nowIso,
            }).catch(() => {});
          } else await models.createProxyPool({
            name: `${ipTypePool === "datacenter" ? "DC" : "Resi"}-${r.egressIp} [${cc}]`,
            proxyUrl: r.proxyUrl,
            type: r.protocol === "socks5" ? "socks5" : "http",
            isActive: true,
            strictProxy: strictNoProxyFlag,
            noProxy: "127.0.0.1,localhost",
            ingressIp: r.ingressIp || r.egressIp,
            egressIp: r.egressIp,
            loc: cc,
            country: egInfo.country || null,
            countryCode: cc,
            city: egInfo.city || null,
            isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : null,
            asn: egInfo.as || null,
            networkClass: egVerdict.networkClass,
            ipType: ipTypePool,
            isResidential: isResiPool,
            proxyFlagged: Boolean(egVerdict.proxyFlagged || inVerdict.proxyFlagged),
            testStatus: "active",
            lastError: null,
            lastTestedAt: nowIso,
            firstVerifiedAt: nowIso,
            expiresAt,
            consecutiveOk: 2,
            consecutiveFailures: 0,
            totalFailures: 0,
            stabilityPct: 100,
            sourceKind: classifySourceKind(r.proxyUrl),
            latencyMs: r.latencyMs,
            jitterMs: r.jitterMs,
            harvestedBy: "proxy-harvest",
          });
          addedCount += 1;
          addedSamples.push({ hostPort: maskProxyUrl(r.proxyUrl), latencyMs: r.latencyMs, egressIp: r.egressIp, loc: cc });
        }
      }

      state.lastAdded = addedCount;
      state.lastTested = scannedCount;
      state.lastDatacenterBlocked = datacenterBlocked;
      state.lastMessage = `Scanning ${scannedCount}/${unadded.length}: +${addedCount}/${target} pure-resi added, ${datacenterBlocked} DC blocked...`;
    }

    if (rateLimited.length > 0) recordCooldownProxies(rateLimited);

    const allPools = await models.getProxyPools();
    syncHarvestedToResidentialFiles(allPools, { strictNoProxyFlag });
    const lats = addedSamples.map((x) => x.latencyMs).filter((n) => Number.isFinite(n) && n > 0);
    state.avgLatencyMs = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : state.avgLatencyMs;
    state.lastAdded = addedCount;
    state.lastTested = scannedCount;
    state.lastDatacenterBlocked = datacenterBlocked;
    state.lastMessage = `Harvest complete: +${addedCount} live pure-residential (pruned ${state.lastPruned} dead, blocked ${datacenterBlocked} DC/VPN).`;
    state.history = [
      {
        at: new Date().toISOString(),
        added: addedCount,
        retained: pr.kept || 0,
        tested: scannedCount,
        datacenterBlocked,
        pruned: state.lastPruned,
        proxies: addedSamples.slice(0, 10),
      },
      ...(state.history || []),
    ].slice(0, 10);

    await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
  } catch (err) {
    state.lastMessage = `Cycle failed: ${err.message}`;
  } finally {
    state._inCycle = false;
    if (state.loopIntervalMinutes === 0) {
      state.running = false;
      saveHarvesterConfig({ running: false });
    }
  }
}

async function verifyAiEndpoints(proxyInput, timeoutMs = 4500) {
  const parsed = parseProxyParts(proxyInput);
  if (!parsed) return { ok: false, reason: "Invalid proxy URL" };
  let dispatcher;
  try {
    dispatcher = createProbeAgent(parsed.proxyUrl, timeoutMs);
    const results = await Promise.allSettled(
      AI_PROBE_URLS.map(async (aiUrl) => {
        const res = await Promise.race([
          undiciFetch(aiUrl, {
            dispatcher,
            redirect: "manual",
            headers: {
              "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36",
              "Connection": "close",
            },
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("AI endpoint timeout")), timeoutMs)),
        ]);
        await res.body?.cancel?.().catch(() => {});
        return res.status;
      })
    );
    const statuses = results.map((r) => (r.status === "fulfilled" ? r.value : null));
    const okCount = statuses.filter((st) => st !== null && st !== 403 && st !== 402 && st !== 407 && st < 500).length;
    if (okCount < AI_PROBE_URLS.length) {
      return { ok: false, reason: `AI endpoint incompatible (${statuses.map((s) => s ?? "timeout/err").join(", ")})` };
    }
    return { ok: true, statuses };
  } catch (err) {
    return { ok: false, reason: err?.message || "AI endpoint check failed" };
  } finally {
    try { await Promise.race([dispatcher?.destroy?.().catch(() => {}), new Promise((r) => setTimeout(r, 150))]); } catch {}
  }
}

export async function probePoolTarget({ poolId, proxyUrl, saveIfValid = false, strictNoProxyFlag = false }) {
  const m = await import("@/models");
  let pool = null;
  let url = proxyUrl;
  if (poolId) {
    pool = await m.getProxyPoolById(poolId);
    url = pool?.proxyUrl;
  }
  const parsed = parseProxyParts(url);
  if (!parsed || isForbiddenProxyHost(parsed.host)) {
    return {
      success: false,
      error: "Invalid, forbidden, or missing proxy URL",
      probe: {
        ok: false,
        verdict: "invalid_url",
        reason: "Invalid, loopback, or forbidden proxy URL",
        proxyUrl: url ? maskProxyUrl(url) : null,
        tcpMs: null,
        latencyMs: null,
        jitterMs: null,
        egressIp: null,
        passes: [],
        asn: { ingress: null, egress: null },
        testedAt: new Date().toISOString(),
      },
    };
  }

  const testedAt = new Date().toISOString();
  let tcp = await tcpPrecheck(parsed.proxyUrl, 4500);
  if (!tcp.ok) {
    tcp = await tcpPrecheck(parsed.proxyUrl, 4500);
  }
  if (!tcp.ok) {
    const probe = {
      ok: false,
      verdict: "tcp_failed",
      reason: "TCP connect timeout/refused",
      proxyUrl: maskProxyUrl(parsed.proxyUrl),
      protocol: parsed.protocol,
      tcpMs: null,
      latencyMs: null,
      jitterMs: null,
      egressIp: null,
      passes: [],
      asn: { ingress: null, egress: null },
      message: "TCP connect timeout/refused",
      testedAt,
    };
    if (poolId && pool && !PINNED_POOL_IDS.has(poolId)) {
      const conns = await m.getProviderConnections().catch(() => []);
      const isBound = (conns || []).some((c) => c?.isActive !== false && (c?.providerSpecificData?.proxyPoolId === poolId || c?.proxyPoolId === poolId));
      const nextFails = (Number(pool.consecutiveFailures) || 0) + 1;
      if (!isBound) {
        await m.deleteProxyPools([poolId]).catch(() => {});
      } else {
        await m.updateProxyPool(poolId, {
          isActive: false,
          testStatus: "error",
          lastError: probe.reason,
          consecutiveFailures: nextFails,
          totalFailures: (Number(pool.totalFailures) || 0) + 1,
          consecutiveOk: 0,
          lastTestedAt: testedAt,
        }).catch(() => {});
      }
    }
    return { success: true, saved: false, probe, pool };
  }

  const r = await probeProxyMultiPass(parsed.proxyUrl, 2, 9500, { requireAllPasses: false, requireStaticEgress: false });
  const ingressIpResolved = r.ingressIp || (await resolveIngressIp(parsed.host));
  const ipsToLookup = Array.from(new Set([ingressIpResolved, r.egressIp].filter(Boolean)));
  const asnMap = ipsToLookup.length ? await lookupAsnBatch(ipsToLookup).catch(() => ({})) : {};

  const inInfo = asnMap[ingressIpResolved] || null;
  const egInfo = r.egressIp ? (asnMap[r.egressIp] || null) : null;
  const inV = classifyAsnStrict(inInfo, { strictNoProxyFlag });
  const egV = r.egressIp ? classifyAsnStrict(egInfo, { strictNoProxyFlag }) : null;

  const asnSummary = (ip, info, v) => ip ? {
    ip,
    countryCode: info?.countryCode || null,
    city: info?.city || null,
    isp: info?.isp || null,
    as: info?.as || null,
    hosting: Boolean(info?.hosting || info?.security_hosting),
    proxyFlagged: Boolean(v?.proxyFlagged),
    networkClass: v?.networkClass || "unverified",
    ok: Boolean(v?.ok),
    source: info?.source || (info?.isp ? "asn-cache" : "none"),
    reason: v?.reason || "ASN unavailable",
  } : null;

  const inSummary = asnSummary(ingressIpResolved, inInfo, inV);
  const egSummary = r.egressIp ? asnSummary(r.egressIp, egInfo, egV) : null;

  let ok = Boolean(r.ok);
  let verdict = r.verdict || "tls_failed";
  let reason = r.reason || "Probe failed";

  if (r.ok) {
    if (!inV.ok || !egV?.ok) {
      ok = false;
      const badV = !egV?.ok ? egV : inV;
      verdict = badV?.networkClass === "proxy_flagged" ? "proxy_flagged" : "datacenter_blocked";
      reason = !egV?.ok ? `Egress blocked: ${egV?.reason}` : `Ingress blocked: ${inV.reason}`;
    } else if (inV.ipType === "datacenter" || egV?.ipType === "datacenter") {
      verdict = "valid_datacenter";
      reason = `2/2 TLS + Datacenter/VPS verified (Anti-429 OFF, ${r.latencyMs}ms)`;
    } else {
      verdict = "valid_residential";
      reason = `2/2 TLS + Dual-ASN ${egV.networkClass === "mobile" ? "Mobile ISP" : "Pure-Residential"} verified (${r.latencyMs}ms)`;
    }
  }

  const probe = {
    ok,
    verdict,
    reason,
    proxyUrl: maskProxyUrl(parsed.proxyUrl),
    protocol: parsed.protocol,
    status: r.status || (ok ? 200 : 502),
    rateLimited: Boolean(r.rateLimited),
    tcpMs: tcp.tcpMs,
    latencyMs: r.latencyMs ?? null,
    jitterMs: r.jitterMs ?? null,
    ingressIp: ingressIpResolved,
    egressIp: r.egressIp || null,
    loc: r.loc || egInfo?.countryCode || null,
    isp: egInfo?.isp || null,
    networkClass: egV?.networkClass || inV.networkClass,
    isResidential: Boolean(ok && egV?.isResidential),
    passes: r.passes || [],
    asn: { ingress: inSummary, egress: egSummary },
    message: reason,
    testedAt,
  };

  if (poolId && pool) {
    try {
      const lc = computeSevenDayLifecycle(pool);
      const nextStatus = ok
        ? "active"
        : verdict === "rate_limited"
          ? "degraded"
          : verdict === "datacenter_blocked"
            ? "datacenter_blocked"
            : verdict === "proxy_flagged"
              ? "proxy_flagged"
              : "error";
      const prevOk = Number(pool.consecutiveOk) || 0;
      const prevFails = Number(pool.consecutiveFailures) || 0;
      const totalFails = (Number(pool.totalFailures) || 0) + (ok ? 0 : 1);
      const nextOk = ok ? prevOk + 1 : 0;
      const prevFailsNow = (Number(pool.consecutiveFailures) || 0) + (ok ? 0 : 1);
      const isHardFail = !ok && !probe.rateLimited;
      if (isHardFail && !PINNED_POOL_IDS.has(poolId)) {
        const conns = await m.getProviderConnections().catch(() => []);
        const isBound = (conns || []).some((c) => c?.isActive !== false && (c?.providerSpecificData?.proxyPoolId === poolId || c?.proxyPoolId === poolId));
        if (!isBound) {
          await m.deleteProxyPools([poolId]).catch(() => {});
          return { success: true, saved: false, deleted: true, probe, pool };
        }
      }
      await m.updateProxyPool(poolId, {
        isActive: ok || PINNED_POOL_IDS.has(poolId),
        testStatus: nextStatus,
        lastError: ok ? null : reason,
        latencyMs: probe.latencyMs ?? pool?.latencyMs ?? null,
        jitterMs: probe.jitterMs ?? pool?.jitterMs ?? null,
        ingressIp: probe.ingressIp || pool?.ingressIp || null,
        egressIp: probe.egressIp || pool?.egressIp || null,
        loc: probe.loc || pool?.loc || null,
        country: egInfo?.country || pool?.country || null,
        countryCode: egInfo?.countryCode || probe.loc || pool?.countryCode || null,
        city: egInfo?.city || pool?.city || null,
        isp: egInfo?.isp ? String(egInfo.isp).slice(0, 48) : (pool?.isp || null),
        asn: egInfo?.as || pool?.asn || null,
        networkClass: egV?.networkClass || pool?.networkClass || "unverified",
        ipType: egV?.ipType || pool?.ipType || "unverified",
        isResidential: Boolean(egV?.isResidential && inV.isResidential),
        proxyFlagged: Boolean(egV?.proxyFlagged || inV.proxyFlagged),
        consecutiveOk: nextOk,
        consecutiveFailures: ok ? 0 : prevFails + 1,
        totalFailures: totalFails,
        stabilityPct: Math.round((Math.max(1, nextOk) / Math.max(1, nextOk + totalFails)) * 100),
        firstVerifiedAt: lc.firstVerifiedAt,
        expiresAt: lc.expiresAt,
        lastTestedAt: testedAt,
      });
    } catch {}
  }

  let created = null;
  if (!poolId && ok && saveIfValid) {
    try {
      const cc = egInfo?.countryCode || probe.loc || "XX";
      const isResiSave = Boolean(egV?.isResidential && inV.isResidential);
      const ipTypeSave = (inV.ipType === "datacenter" || egV?.ipType === "datacenter") ? "datacenter" : (egV?.ipType || "residential");
      const expiresAt = new Date(Date.now() + SEVEN_DAY_TTL_MS).toISOString();
      created = await m.createProxyPool({
        name: `${ipTypeSave === "datacenter" ? "DC" : "Resi"}-${probe.egressIp} [${cc}]`,
        proxyUrl: parsed.proxyUrl,
        type: parsed.protocol === "socks5" ? "socks5" : "http",
        isActive: true,
        strictProxy: true,
        noProxy: "127.0.0.1,localhost",
        ingressIp: probe.ingressIp,
        egressIp: probe.egressIp,
        loc: cc,
        country: egInfo?.country || null,
        countryCode: cc,
        city: egInfo?.city || null,
        isp: egInfo?.isp ? String(egInfo.isp).slice(0, 48) : null,
        asn: egInfo?.as || null,
        testStatus: "active",
        lastError: null,
        lastTestedAt: testedAt,
        firstVerifiedAt: testedAt,
        expiresAt,
        consecutiveOk: 2,
        consecutiveFailures: 0,
        totalFailures: 0,
        stabilityPct: 100,
        latencyMs: probe.latencyMs,
        jitterMs: probe.jitterMs,
        isResidential: isResiSave,
        ipType: ipTypeSave,
        networkClass: egV?.networkClass || (isResiSave ? "residential" : "datacenter"),
        proxyFlagged: Boolean(egV?.proxyFlagged || inV.proxyFlagged),
        sourceKind: classifySourceKind(parsed.proxyUrl),
        harvestedBy: "proxy-harvest",
      });
      const allPools = await m.getProxyPools().catch(() => []);
      syncHarvestedToResidentialFiles(allPools, { strictNoProxyFlag });
      await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
    } catch {}
  }

  return {
    success: true,
    saved: Boolean(created),
    message: created ? `Validated and saved ${created.name} to 7-Day pool` : reason,
    probe,
    pool: created || pool || null,
  };
}

export async function probeAllPools(strictNoProxyFlag = false) {
  const m = await import("@/models");
  const pools = (await m.getProxyPools().catch(() => [])) || [];
  const results = [];
  let passed = 0;
  let failed = 0;
  await runWithConcurrency(pools, 12, async (p) => {
    if (PINNED_POOL_IDS.has(p.id)) {
      passed += 1;
      return;
    }
    const r = await probePoolTarget({ poolId: p.id, strictNoProxyFlag });
    if (r.probe?.ok) passed += 1;
    else failed += 1;
    results.push({ id: p.id, name: p.name, probe: r.probe });
  });
  const remaining = await m.getProxyPools().catch(() => []);
  syncHarvestedToResidentialFiles(remaining);
  await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
  return {
    results,
    summary: { passed, failed, total: pools.length },
    message: `Probe validation finished: ${passed} live pure-residential, ${failed} failed/blocked (of ${pools.length}).`,
  };
}

export async function executePruneCycle(strictNoProxyFlag = true) {
  if (isPythonHarvestActive()) {
    state.lastMessage = "Python deep-proxy-harvest active; skipping overlapping prune.";
    return { deleted: 0, kept: 0, datacenterBlocked: 0, skipped: true };
  }
  const m = await import("@/models");
  const stats = await pruneAndVerifyHarvestedPools({
    getProxyPools: m.getProxyPools,
    deleteProxyPools: m.deleteProxyPools,
    updateProxyPool: m.updateProxyPool,
    getProviderConnections: m.getProviderConnections,
    strictNoProxyFlag,
    deleteDeadImmediate: false,
  });
  state.lastPruned = stats.deleted;
  state.lastDatacenterBlocked = stats.datacenterBlocked || 0;
  const remaining = await m.getProxyPools().catch(() => []);
  syncHarvestedToResidentialFiles(remaining);
  await undiciFetch("http://127.0.0.1:20189/reload", { method: "POST", body: "{}", signal: AbortSignal.timeout(2000) }).catch(() => {});
  state.lastMessage = `Pruned: deleted ${stats.deleted} dead/DC (${stats.datacenterBlocked} DC), kept ${stats.kept} live.`;
  return stats;
}
