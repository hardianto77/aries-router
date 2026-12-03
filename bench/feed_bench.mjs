// Funnel bench for the Aries residential harvester.
// Prints: curated -> dc-prefilter -> tcp alive -> tls/genai pass -> unique residential
// Usage: cd /opt/aries-router && DATA_DIR=/home/ubuntu/.aries-router \
//        /opt/node-22.23.4/bin/node --max-old-space-size=768 bench/feed_bench.mjs
import fs from "fs";
import path from "path";
import { register } from "node:module";
import { pathToFileURL } from "url";

const hookPath = path.resolve("scripts/auth-guard-hooks.mjs");
if (fs.existsSync(hookPath)) {
  register(pathToFileURL(hookPath).href);
}

const H = await import("../src/lib/network/pureResidentialHarvester.js");
const { HARVEST_FEEDS } = H;

const EXTRA = JSON.parse(process.env.BENCH_EXTRA_FEEDS || "[]");
const feeds = [...HARVEST_FEEDS, ...EXTRA];
const DROP = (process.env.BENCH_DROP || "").split(",").filter(Boolean);

const t0 = Date.now();
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;

const perFeed = [];
await Promise.all(
  feeds.map(async (f) => {
    if (DROP.some((d) => f.url.includes(d))) return;
    const s = Date.now();
    try {
      const res = await fetch(f.url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) {
        perFeed.push({ url: f.url, proto: f.protocol, raw: 0, err: "HTTP " + res.status, ms: Date.now() - s });
        return;
      }
      const text = await res.text();
      let n = 0;
      if (f.url.includes("geonode.com")) {
        try { n = (JSON.parse(text).data || []).length; } catch { n = 0; }
      } else {
        n = text.split(/\r?\n/).filter((L) => ipre.test(L.trim())).length;
      }
      perFeed.push({ url: f.url, proto: f.protocol, raw: n, ms: Date.now() - s });
    } catch (e) {
      perFeed.push({ url: f.url, proto: f.protocol, raw: 0, err: String(e.message).slice(0, 40), ms: Date.now() - s });
    }
  })
);

const rawTotal = perFeed.reduce((a, b) => a + b.raw, 0);

// Full candidate normalization (dedupe + cooldown filter + exclude)
const cands = await H.fetchFeedCandidates(40000, EXTRA, {
  excludeUrls: new Set(),
  includeLocalSeeds: false,
  includePreviousPoolFile: false,
});
const tFetch = Date.now() - t0;

// DC prefilter
const dcCache = fs.existsSync("/home/ubuntu/.aries-router/asn_cache.json")
  ? JSON.parse(fs.readFileSync("/home/ubuntu/.aries-router/asn_cache.json", "utf8"))
  : {};
const dcHosts = new Set();
for (const [ip, v] of Object.entries(dcCache)) {
  if (v && (v.hosting || v.asname && /hosting|datacenter|cloud|amazon|google|microsoft|ovh|hetzner|digitalocean|linode|vultr|contabo|alibaba|tencent/i.test(v.asname))) dcHosts.add(ip);
}

const CONC = Number(process.env.BENCH_CONC || 200);
const LIVE = Number(process.env.BENCH_LIVE || 4000);
const slice = cands.slice(0, LIVE);

let idx = 0, tcpAlive = 0, tlsPass = 0, tlsRL = 0, dcPre = 0;
const FAILREASONS = {};
const passed = [];
const s2 = Date.now();

async function worker() {
  while (idx < slice.length) {
    const u = slice[idx++];
    const ip = u.replace(/^\w+:\/\//, "").split(":")[0];
    if (dcHosts.has(ip)) { dcPre++; continue; }
    const ok = await H.tcpPrecheck(u, 900).catch(() => false);
    if (!ok) continue;
    tcpAlive++;
    const r = await H.probeProxyMultiPass(u, 2, 3500).catch(() => ({ ok: false, reason: "throw" }));
    if (r.ok) { tlsPass++; passed.push(u); }
    else if (r.rateLimited) tlsRL++;
    else {
      const key = String(r.reason || "unknown").replace(/\d+ms/g, "Nms").replace(/pass \d: /, "").slice(0, 48);
      FAILREASONS[key] = (FAILREASONS[key] || 0) + 1;
    }
  }
}
await Promise.all(Array.from({ length: CONC }, worker));

// strict classification of the survivors
const uniq = [...new Set(passed)];

console.log("\n===== PER FEED =====");
for (const p of perFeed.sort((a, b) => b.raw - a.raw)) {
  console.log(
    String(p.raw).padStart(6),
    p.ms.toString().padStart(6) + "ms",
    (p.proto || "").padEnd(7),
    (p.err || "").padEnd(22),
    p.url.replace(/^https?:\/\/(raw\.githubusercontent\.com|cdn\.jsdelivr\.net\/gh|api\.)?/, "").slice(0, 78)
  );
}

console.log("\n===== FUNNEL =====");
console.log(`feeds                    ${perFeed.length}`);
console.log(`raw lines parsed         ${rawTotal}`);
console.log(`curated (deduped)        ${cands.length}   [fetch ${tFetch}ms]`);
console.log(`tested (capped)          ${slice.length}`);
console.log(`dc cached prefiltered    ${dcPre}`);
console.log(`tcp alive                ${tcpAlive}  (${(100 * tcpAlive / Math.max(1, slice.length)).toFixed(1)}%)`);
console.log(`tls + genai 204 (2/2)    ${tlsPass}  (${(100 * tlsPass / Math.max(1, tcpAlive)).toFixed(1)}% of tcp)`);
console.log(`rate limited             ${tlsRL}`);
console.log(`unique passed            ${uniq.length}`);
console.log(`probe wall               ${((Date.now() - s2) / 1000).toFixed(1)}s  conc=${CONC}`);

fs.writeFileSync(
  (process.env.BENCH_OUT || "/tmp/bench_passed.json"),
  JSON.stringify({ at: new Date().toISOString(), ttlMs: 2200, uniq, byProto: uniq.reduce((a, u) => ((a[u.split(":")[0]] = (a[u.split(":")[0]] || 0) + 1), a), {}) }, null, 1)
);
console.log("\n===== FAIL REASONS =====");
for (const [k, v] of Object.entries(FAILREASONS).sort((a, b) => b[1] - a[1]).slice(0, 18))
  console.log(String(v).padStart(6), k);
console.log("passed -> " + (process.env.BENCH_OUT || "/tmp/bench_passed.json"));
