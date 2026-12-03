
import fs from "fs";
const H = await import("../src/lib/network/pureResidentialHarvester.js");
const FEEDS = H.HARVEST_FEEDS;
const PER = Number(process.env.PER || 150);
const ipre = /^(?:[a-z0-9]+:\/\/)?(?:\S+@)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/i;
function sample(a,n){ if(a.length<=n) return a; const s=a.length/n,o=[]; for(let i=0;i<n;i++) o.push(a[Math.floor(i*s)]); return o; }

const lists = await Promise.all(FEEDS.map(async f => {
  try { const r = await fetch(f.url,{signal:AbortSignal.timeout(12000)}); const t = await r.text();
    const set=new Set();
    for (const L of t.split(/\r?\n/)) { const m=ipre.exec(L.trim()); if(m) set.add(`${f.protocol}://${m[1]}:${m[2]}`); }
    return sample([...set],PER);
  } catch { return []; }
}));
const cands = [...new Set(lists.flat())];

// stage 1: tcp
let i=0; const tcp=[];
await Promise.all(Array.from({length:400}, async()=>{ while(i<cands.length){ const u=cands[i++];
  if (await H.tcpPrecheck(u,800).catch(()=>false)) tcp.push(u); } }));

// stage 2: one strict pass on tcp-alive, capture reasons + latency
const reasons=new Map(); const oks=[]; const lat=[]; const egressDc=new Map();
let j=0;
await Promise.all(Array.from({length:120}, async()=>{ while(j<tcp.length){ const u=tcp[j++];
  const r = await H.probeProxyStrict(u,3500,{}).catch(e=>({ok:false,reason:"throw:"+e.message}));
  if (r.ok) { oks.push({u,lat:r.latencyMs,ip:r.egressIp,genai:r.genaiLatMs}); lat.push(r.latencyMs); }
  else { const k=(r.reason||"?").replace(/[0-9.]+/g,"N").slice(0,60); reasons.set(k,(reasons.get(k)||0)+1); }
  if (r.egressIp) egressDc.set(r.egressIp,(egressDc.get(r.egressIp)||0)+1);
} }));
const med = lat.length? lat.sort((a,b)=>a-b)[Math.floor(lat.length/2)] : null;
console.log(`feeds=${FEEDS.length} cands=${cands.length} tcp=${tcp.length} (${(100*tcp.length/cands.length).toFixed(1)}%)`);
console.log(`strict ok=${oks.length} (${(100*oks.length/Math.max(1,tcp.length)).toFixed(2)}% of tcp) medianLat=${med}ms`);
console.log("\n--- fail reasons ---");
for (const [k,v] of [...reasons].sort((a,b)=>b[1]-a[1])) console.log(String(v).padStart(5), k);
console.log("\n--- pass latency buckets ---");
const b={}; for(const l of lat){ const k=l<1000?"<1s":l<2000?"1-2s":l<3000?"2-3s":"3s+"; b[k]=(b[k]||0)+1; } console.log(b);
console.log("\n--- sample passes ---");
for (const o of oks.slice(0,15)) console.log(`${o.u}  ${o.lat}ms genai=${o.genai} egress=${o.ip}`);
fs.writeFileSync("/tmp/prof.json", JSON.stringify({cands:cands.length,tcp,oks},null,1));
