import { getDashboardJob, updateDashboardJob } from "./dashboardJobs.js";

const handlers = {};
export function registerDashboardJobHandler(kind, fn) { handlers[kind] = fn; }
export function getDashboardJobHandler(kind) { return handlers[kind] || null; }

registerDashboardJobHandler("health-check", async (job, setProgress) => {
  const { getProxyPools, getProxyPoolById } = await import("@/models");
  const { probePoolTarget, runWithConcurrency, syncHarvestedToResidentialFiles } = await import("@/lib/network/harvestCore.js");

  const requestedIds = Array.isArray(job?.payload?.poolIds) ? job.payload.poolIds.filter(Boolean) : [];
  let targets = [];
  if (requestedIds.length > 0) {
    const fetched = await Promise.all(requestedIds.map((id) => getProxyPoolById(id).catch(() => null)));
    targets = fetched.filter(Boolean);
  } else {
    targets = await getProxyPools().catch(() => []);
  }

  const total = targets.length;
  let processed = 0;
  let alive = 0;
  const deadIds = [];

  await runWithConcurrency(targets, 12, async (pool) => {
    const current = await getDashboardJob(job.id);
    if (current?.status === "cancelled") return;

    if (pool.id === "warp-local-40000") {
      alive += 1;
    } else {
      const res = await probePoolTarget({
        poolId: pool.id,
        strictNoProxyFlag: pool.strictProxy === true || pool.isResidential === true,
      }).catch(() => ({ probe: { ok: false } }));
      if (res?.probe?.ok) {
        alive += 1;
      } else {
        deadIds.push(pool.id);
      }
    }

    processed += 1;
    if (processed % 3 === 0 || processed === total) {
      const pct = total > 0 ? Math.round((processed / total) * 100) : 100;
      await setProgress(pct);
      await updateDashboardJob(job.id, {
        message: `Checked ${processed}/${total} proxies (${alive} alive, ${deadIds.length} failed)`,
      }).catch(() => {});
    }
  });

  const allPools = await getProxyPools().catch(() => []);
  syncHarvestedToResidentialFiles(allPools);

  const summary = `Health check complete: ${alive} alive, ${deadIds.length} failed (of ${total})`;
  await updateDashboardJob(job.id, { message: summary }).catch(() => {});
  return { alive, dead: deadIds.length, deadIds, total };
});

registerDashboardJobHandler("deploy-relay", async (job, setProgress) => {
  const provider = String(job?.payload?.provider || "").toLowerCase();
  const form = job?.payload?.form || {};
  await setProgress(20);
  let mod;
  if (provider === "cloudflare") mod = await import("@/app/api/proxy-pools/cloudflare-deploy/route.js");
  else if (provider === "vercel") mod = await import("@/app/api/proxy-pools/vercel-deploy/route.js");
  else if (provider === "deno") mod = await import("@/app/api/proxy-pools/deno-deploy/route.js");
  else if (provider === "netlify") mod = await import("@/app/api/proxy-pools/netlify-deploy/route.js");
  else throw new Error(`Unsupported relay provider: ${provider}`);

  const req = new Request(`http://127.0.0.1/api/proxy-pools/${provider}-deploy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(form),
  });
  const res = await mod.POST(req);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || data?.message || `${provider} relay deploy failed`);
  await updateDashboardJob(job.id, { message: data?.message || `${provider} relay deployed` }).catch(() => {});
  return data;
});

export async function runDashboardJob(jobId) {
  const job = await getDashboardJob(jobId);
  if (!job) return null;
  const fn = handlers[job.kind];
  if (!fn) return job;
  try {
    await updateDashboardJob(jobId, { status: "running" });
    const result = await fn(job, (p) => updateDashboardJob(jobId, { progress: p }));
    await updateDashboardJob(jobId, { status: "done", progress: 100, result: result ?? null });
  } catch (e) {
    await updateDashboardJob(jobId, { status: "error", error: String(e?.message || e).slice(0, 500) });
  }
  return getDashboardJob(jobId);
}
export default handlers;
