
import fs from "fs"; import path from "path"; import { register } from "node:module"; import { pathToFileURL } from "url";
const hookPath = path.resolve("scripts/auth-guard-hooks.mjs");
if (fs.existsSync(hookPath)) register(pathToFileURL(hookPath).href);
const H = await import("../src/lib/network/pureResidentialHarvester.js");
console.log("LIMITS", H.MAX_SINGLE_LATENCY_MS, H.MAX_AVG_LATENCY_MS, H.MAX_JITTER_MS, H.PROBE_TIMEOUT_MS);
for (const u of process.env.PROBES.split(",")) {
  const r = await H.probeProxyMultiPass(u, 2, 3500).catch(e => ({ok:false,reason:String(e.message)}));
  console.log(u, "=>", JSON.stringify(r));
}
