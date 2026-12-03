import fs from 'fs';
import { probeProxyStrict, probeProxyMultiPass, tcpPrecheck } from './src/lib/network/pureResidentialHarvester.js';
const urls = fs.readFileSync('/tmp/urls.txt','utf8').split('\n').map(s=>s.trim()).filter(Boolean);
for (const u of urls) {
  const t0=Date.now(), ts=Date.now();
  const tcp = await tcpPrecheck(u); const tcpMs=Date.now()-ts;
  const single = await probeProxyStrict(u);
  const multi = await probeProxyMultiPass(u,2);
  console.log(JSON.stringify({u:u.replace(/\/\/([^:]+):[^@]+@/,'//***:***@'), tcp, tcpMs,
    ok:single.ok, reason:single.reason||null, lat:single.latencyMs??null, jit:single.jitterMs??null,
    multiOk:multi.ok, multiReason:multi.reason||null, totalMs:Date.now()-t0}));
}
