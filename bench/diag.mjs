
import fs from "fs";
const H = await import("../src/lib/network/pureResidentialHarvester.js");
const FEEDS = H.HARVEST_FEEDS;
const PER = Number(process.env.PER || 60), CONC = Number(process.env.CONC || 120);
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;
const t0 = Date.now();
const fetched = await Promise.all(FEEDS.map(async (f) => {
  try {
    const res = await fetch(f.url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return [];
    const text = await res.text(); const set = new Set();
    if (f.url.includes("geonode.com")) for (const d of (JSON.parse(text).data || [])) set.add(`${d.protocols ? d.protocols[0] : "http"}://${d.ip}:${d.port}`);
    else for (const L of text.split(/\r?\n/)) { const m = ipre.exec(L.trim()); if (m) set.add(`${f.protocol}://${m[1]}:${m[2]}`); }
    return [...set];
  } catch { return []; }
}));
const all = [...new Set(fetched.flat())];
const sample = (n) => { if (all.length <= n) return all; const s = all.length / n, o = []; for (let i = 0; i < n; i++) o.push(all[Math.floor(i * s)]); return o; };
const jobs = sample(Number(process.env.TOTAL || 900));
let idx = 0; const reasons = new Map(); let tcp = 0;
const bump = (k) => reasons.set(k, (reasons.get(k) || 0) + 1);
async function worker() {
  while (idx < jobs.length) {
    const u = jobs[idx++];
    const ip = u.split("://")[1].split(":")[0];
    if (!(await H.tcpPrecheck(u, 800).catch(() => false))) { bump("tcp dead"); continue; }
    tcp++;
    const r = await H.probeProxyStrict(u, 2800, { maxSingleLatencyMs: 1800, maxAvgLatencyMs: 1600, maxJitterMs: 1200 }).catch((e) => ({ ok: false, reason: "throw" }));
    if (r.ok) { bump("PASS"); fs.appendFileSync("/tmp/diag_pass.txt", u + "\n"); }
    else bump(String(r.reason || "?").replace(/\d+m?s/g, "Nms").slice(0, 34));
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`sampled ${jobs.length} tcp ${tcp} wall ${((Date.now() - t0) / 1000).toFixed(0)}s rss ${Math.round(process.memoryUsage().rss / 1048576)}MB`);
for (const [k, v] of [...reasons.entries()].sort((a, b) => b[1] - a[1])) console.log(String(v).padStart(5), k);
