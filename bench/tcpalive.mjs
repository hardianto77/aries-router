
import fs from "fs";
const H = await import("../src/lib/network/pureResidentialHarvester.js");
const FEEDS = H.HARVEST_FEEDS;
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;
const fetched = await Promise.all(FEEDS.slice(0,12).map(async (f) => {
  try { const res = await fetch(f.url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return []; const text = await res.text(); const set = new Set();
    if (f.url.includes("geonode.com")) for (const d of (JSON.parse(text).data||[])) set.add(`${d.protocols?d.protocols[0]:"http"}://${d.ip}:${d.port}`);
    else for (const L of text.split(/\r?\n/)) { const m = ipre.exec(L.trim()); if (m) set.add(`${f.protocol}://${m[1]}:${m[2]}`); }
    return [...set]; } catch { return []; }
}));
const all=[...new Set(fetched.flat())].slice(0,1400);
let idx=0; const alive=[];
await Promise.all(Array.from({length:200}, async()=>{ while(idx<all.length){ const u=all[idx++]; if(await H.tcpPrecheck(u,700).catch(()=>false)) alive.push(u);} }));
fs.writeFileSync("/tmp/tcpalive.txt", alive.join("\n"));
console.log("tcp alive", alive.length, "of", all.length);
