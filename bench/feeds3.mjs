
import fs from "fs";
const H = await import("../src/lib/network/pureResidentialHarvester.js");
const FEEDS = H.HARVEST_FEEDS;
const PER = Number(process.env.PER || 120);
const CONC = Number(process.env.CONC || 400);
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;

const dcCache = fs.existsSync("/home/ubuntu/.aries-router/asn_cache.json")
  ? JSON.parse(fs.readFileSync("/home/ubuntu/.aries-router/asn_cache.json", "utf8")) : {};
const dcHosts = new Set();
for (const [ip, v] of Object.entries(dcCache)) if (v && (v.hosting || (v.asname && /hosting|datacenter|cloud|amazon|google|microsoft|ovh|hetzner|digitalocean|linode|vultr|contabo|alibaba|tencent/i.test(v.asname)))) dcHosts.add(ip);

// deterministic even-spaced sample => avoids "first N lines are dead" bias
function sample(arr, n) {
  if (arr.length <= n) return arr;
  const step = arr.length / n, out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  return out;
}

const t0 = Date.now();
const fetched = await Promise.all(FEEDS.map(async (f) => {
  try {
    const res = await fetch(f.url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { f, list: [], err: "HTTP " + res.status };
    const text = await res.text();
    const set = new Set();
    if (f.url.includes("geonode.com")) for (const d of (JSON.parse(text).data || [])) set.add(`${d.protocols ? d.protocols[0] : "http"}://${d.ip}:${d.port}`);
    else for (const L of text.split(/\r?\n/)) { const m = ipre.exec(L.trim()); if (m) set.add(`${f.protocol}://${m[1]}:${m[2]}`); }
    return { f, list: [...set] };
  } catch (e) { return { f, list: [], err: String(e.message).slice(0, 30) }; }
}));

const jobs = [];
for (const { f, list } of fetched) for (const u of sample(list, PER)) jobs.push({ u, url: f.url });
const tFetch = Date.now() - t0;

let i = 0, tcpAlive = 0, tlsPass = 0, dcPre = 0;
const stat = new Map();
const add = (url, k) => { const s = stat.get(url) || { tcp: 0, pass: 0, n: 0 }; s[k]++; stat.set(url, s); };
for (const j of jobs) add(j.url, "n");
const passed = [];
async function worker() {
  while (i < jobs.length) {
    const { u, url } = jobs[i++];
    const ip = u.split("://")[1].split(":")[0];
    if (dcHosts.has(ip)) { dcPre++; continue; }
    const ok = await H.tcpPrecheck(u, 800).catch(() => false);
    if (!ok) continue;
    tcpAlive++; add(url, "tcp");
    const r = await H.probeProxyMultiPass(u, 2, 3500).catch(() => ({ ok: false }));
    if (r.ok) { tlsPass++; add(url, "pass"); passed.push(u); }
  }
}
const s2 = Date.now();
await Promise.all(Array.from({ length: CONC }, worker));

console.log("\n===== FEED QUALITY (even-spaced sample) =====");
console.log("tested tcp  pass  yield%  feed");
for (const [url, s] of [...stat.entries()].sort((a, b) => (b[1].pass / Math.max(1, b[1].n)) - (a[1].pass / Math.max(1, a[1].n)))) {
  const short = url.replace(/^https?:\/\/(raw\.githubusercontent\.com|cdn\.jsdelivr\.net\/gh|api\.[a-z.]+|proxylist\.geonode\.com)\//, "").slice(0, 58);
  console.log(String(s.n).padStart(6), String(s.tcp).padStart(4), String(s.pass).padStart(4),
    ((100 * s.pass / Math.max(1, s.n)).toFixed(2) + "%").padStart(7), " " + short);
}
console.log(`\n===== FUNNEL =====\ntested       ${jobs.length}\ndc prefilter ${dcPre}\ntcp alive    ${tcpAlive}  (${(100 * tcpAlive / jobs.length).toFixed(1)}%)\ntls+genai    ${tlsPass}  (${(100 * tlsPass / Math.max(1, tcpAlive)).toFixed(1)}% of tcp)  unique=${new Set(passed).size}\nfetch        ${tFetch}ms   probe wall ${((Date.now() - s2) / 1000).toFixed(1)}s  conc=${CONC}  rss=${Math.round(process.memoryUsage().rss / 1048576)}MB`);
fs.writeFileSync("/tmp/bench_passed.json", JSON.stringify({ at: new Date().toISOString(), uniq: [...new Set(passed)] }));
