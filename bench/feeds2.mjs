
import fs from "fs";
const H = await import("../src/lib/network/pureResidentialHarvester.js");
const FEEDS = H.HARVEST_FEEDS;
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;
const t0 = Date.now();
const rows = await Promise.all(FEEDS.map(async (f) => {
  const s = Date.now();
  try {
    const res = await fetch(f.url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { url: f.url, proto: f.protocol, set: new Set(), err: "HTTP " + res.status, ms: Date.now() - s };
    const text = await res.text();
    let set = new Set();
    if (f.url.includes("geonode.com")) {
      for (const d of (JSON.parse(text).data || [])) set.add(d.ip + ":" + d.port);
    } else {
      for (const L of text.split(/\r?\n/)) { const m = ipre.exec(L.trim()); if (m) set.add(m[1] + ":" + m[2]); }
    }
    // cap pathological feed explosion per-feed
    return { url: f.url, proto: f.protocol, set, ms: Date.now() - s };
  } catch (e) {
    return { url: f.url, proto: f.protocol, set: new Set(), err: String(e.message).slice(0, 40), ms: Date.now() - s };
  }
}));
const all = new Set();
for (const r of rows) for (const e of r.set) all.add(e);
const count = new Map();
for (const r of rows) for (const e of r.set) count.set(e, (count.get(e) || 0) + 1);
let excl = 0; for (const [e, c] of count) if (c === 1) excl++;
const rowsSorted = rows.slice().sort((a, b) => b.set.size - a.set.size);
for (const r of rowsSorted) {
  const u = r.url.replace(/^https?:\/\/(raw\.githubusercontent\.com|cdn\.jsdelivr\.net\/gh|api\.proxyscrape\.com|proxylist\.geonode\.com)\//, "").slice(0, 62);
  console.log(String(r.set.size).padStart(7), String(r.ms).padStart(6) + "ms", r.proto.padEnd(7), (r.err || "").padEnd(12), u);
}
const t = Date.now() - t0;
const mem = Math.round(process.memoryUsage().rss / 1048576);
const naive = rows.reduce((a, r) => a + r.set.size, 0);
console.log(`\nFEEDS=${rows.length} RAW_SUM=${naive} UNIQUE=${all.size} DUPE_RATE=${((1 - all.size / naive) * 100).toFixed(1)}% SINGLE_FEED_ONLY=${excl} FETCH_MS=${t} RSS=${mem}MB`);
fs.writeFileSync("/tmp/feed_union.txt", [...all].join("\n"));
