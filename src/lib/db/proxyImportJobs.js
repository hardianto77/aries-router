// In-memory proxy-import job store.
//
// Why a server-side job at all: the batch import used to be a loop of client
// POSTs driven by the page component. That loop died with the tab - closing the
// browser, refreshing, or navigating away mid-import stopped it halfway and
// left the operator with pools half-written and no way to resume. "Run in
// background" only ever meant "keep running while this tab stays open".
//
// The job now runs here, on the server, kicked off with setImmediate. The
// browser polls for progress and can leave. That is the same shape as
// importJobs.js (the database restore job), which is why this lives beside it
// rather than in a new subsystem.
//
// Process-local on purpose, same as importJobs: progress is polled by the same
// server that accepted the POST, and a aries restart legitimately abandons
// an in-flight import. Records are kept for RESULT_TTL_MS after completion so
// the dashboard can show the outcome of a run the operator stopped watching.
import { randomUUID } from "node:crypto";

const RESULT_TTL_MS = 15 * 60 * 1000;
// How often the client is told to poll. Fast enough to feel live, slow enough
// that a forgotten tab costs almost nothing.
export const PROXY_IMPORT_POLL_MS = 1000;

function getStore() {
  if (!globalThis._proxyImportJobs) globalThis._proxyImportJobs = new Map();
  return globalThis._proxyImportJobs;
}

function getTimers() {
  if (!globalThis._proxyImportJobsTimers) globalThis._proxyImportJobsTimers = new Map();
  return globalThis._proxyImportJobsTimers;
}

function touch(job) {
  job.updatedAt = new Date().toISOString();
}

/**
 * A proxy URL in the one shape two spellings of the same proxy agree on:
 * scheme and host lowercased, the port made explicit, no trailing slash.
 * Credentials are part of the identity - a rotating provider hands out the same
 * host:port with different user:pass, and those are different proxies.
 * Anything unparseable falls back to the trimmed lowercase string, so a malformed
 * URL still cancels out against its own exact repeat.
 */
function normalizeProxyUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    const scheme = url.protocol.toLowerCase();
    const host = url.hostname.toLowerCase();
    const port =
      url.port || (scheme === "https:" ? "443" : scheme === "http:" ? "80" : "");
    const auth = url.username
      ? `${url.username}${url.password ? `:${url.password}` : ""}@`
      : "";
    return `${scheme}//${auth}${host}${port ? `:${port}` : ""}`;
  } catch {
    return value.toLowerCase();
  }
}

function scheduleResultCleanup(jobId) {
  const timers = getTimers();
  if (timers.has(jobId)) return;
  const timer = setTimeout(() => {
    timers.delete(jobId);
    getStore().delete(jobId);
  }, RESULT_TTL_MS);
  if (typeof timer.unref === "function") timer.unref();
  timers.set(jobId, timer);
}

/**
 * Claim a queued job and run it to completion. One job runs at a time per
 * process: two concurrent bulk inserts of proxy pools race on the same
 * uniqueness check and report a confusing mix of created and skipped rows.
 */
let running = false;

async function drainQueue() {
  if (running) return;
  const store = getStore();
  const next = [...store.values()].find((j) => j.status === "queued");
  if (!next) return;

  running = true;
  next.status = "running";
  next.message = "Import started";
  touch(next);

  try {
    const { createProxyPools, getProxyPools } = await import("@/models");
    const {
      parseProxyParts,
      isForbiddenProxyHost,
      tcpPrecheck,
      probeProxyMultiPass,
      lookupAsnBatch,
      classifyAsnStrict,
      classifySourceKind,
      runWithConcurrency,
      SEVEN_DAY_TTL_MS,
      syncHarvestedToResidentialFiles,
    } = await import("@/lib/network/harvestCore.js");

    const total = Array.isArray(next.entries) ? next.entries.length : 0;
    let created = 0;
    let failed = 0;
    let processed = 0;

    // What makes two rows the same proxy is the URL, not the name. The client
    // derives a name from the host, so every line sharing a host:port - the
    // normal shape of a provider that rotates credentials - arrived with an
    // identical name, and skipping on the NAME dropped all but the first line of
    // a pasted list. Skip on the URL now; a repeated name only gets a numeric
    // suffix so the rows stay tellable apart. The table has no uniqueness
    // constraint, and none is added here.
    const existingPools = await getProxyPools();
    const existingUrls = new Set(
      existingPools.map((p) => normalizeProxyUrl(p.proxyUrl)).filter(Boolean)
    );
    const takenNames = new Set(
      existingPools.map((p) => String(p.name || "").trim()).filter(Boolean)
    );

    const uniqueName = (base) => {
      const name = String(base || "").trim() || "Imported proxy";
      if (!takenNames.has(name)) {
        takenNames.add(name);
        return name;
      }
      for (let n = 2; n < 10000; n += 1) {
        const candidate = `${name} #${n}`;
        if (!takenNames.has(candidate)) {
          takenNames.add(candidate);
          return candidate;
        }
      }
      const fallback = `${name} #${Date.now().toString(36)}`;
      takenNames.add(fallback);
      return fallback;
    };

    let skipped = 0;
    let dead = 0;
    const toVerify = [];

    for (const entry of next.entries || []) {
      const parsed = parseProxyParts(entry.proxyUrl);
      const key = normalizeProxyUrl(parsed?.proxyUrl || entry.proxyUrl);
      if (key && existingUrls.has(key)) {
        skipped += 1;
        processed += 1;
        continue;
      }
      if (!parsed || isForbiddenProxyHost(parsed.host)) {
        dead += 1;
        processed += 1;
        continue;
      }
      if (key) existingUrls.add(key);
      toVerify.push({ entry, parsed });
    }

    next.progress = total > 0 ? Math.round((processed / total) * 100) : 0;
    next.message = toVerify.length > 0
      ? `Verifying ${toVerify.length} proxy URL(s)... (${skipped} duplicate, ${dead} invalid skipped)`
      : `Checked ${processed}/${total} proxies (${skipped} duplicate, ${dead} dead skipped)`;
    next.counts = { created, dead, skipped, failed, processed, total };
    touch(next);

    const CHUNK_SIZE = 25;
    let liveQueue = [];

    const flushLiveBatch = async () => {
      if (liveQueue.length === 0) return;
      const batch = liveQueue;
      liveQueue = [];
      const ips = Array.from(new Set(batch.flatMap((x) => [x.r.ingressIp, x.r.egressIp]).filter(Boolean)));
      const asnMap = ips.length ? await lookupAsnBatch(ips).catch(() => ({})) : {};
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + SEVEN_DAY_TTL_MS).toISOString();

      const docs = batch.map(({ entry, parsed, r }) => {
        const egInfo = asnMap[r.egressIp] || {};
        const egV = classifyAsnStrict(egInfo, { strictNoProxyFlag: false });
        return {
          name: uniqueName(entry.name),
          proxyUrl: parsed.proxyUrl,
          noProxy: "127.0.0.1,localhost",
          type: parsed.protocol === "socks5" ? "socks5" : "http",
          isActive: true,
          strictProxy: Boolean(egV.isResidential),
          ingressIp: r.ingressIp || null,
          egressIp: r.egressIp || null,
          loc: egInfo.countryCode || r.loc || null,
          country: egInfo.country || null,
          countryCode: egInfo.countryCode || r.loc || null,
          city: egInfo.city || null,
          isp: egInfo.isp ? String(egInfo.isp).slice(0, 48) : null,
          asn: egInfo.as || null,
          networkClass: egV.networkClass || "unverified",
          ipType: egV.ipType || "unverified",
          isResidential: egV.isResidential === true,
          proxyFlagged: Boolean(egV.proxyFlagged),
          latencyMs: r.latencyMs || 500,
          jitterMs: r.jitterMs || 0,
          stabilityPct: 100,
          consecutiveOk: r.passesOk || 2,
          consecutiveFailures: 0,
          totalFailures: 0,
          sourceKind: classifySourceKind(parsed.proxyUrl),
          firstVerifiedAt: nowIso,
          expiresAt,
          testStatus: "active",
          lastError: null,
          lastTestedAt: nowIso,
        };
      });

      try {
        await createProxyPools(docs);
        created += docs.length;
      } catch (err) {
        failed += docs.length;
        if (!next.error) next.error = err?.message || "Failed to save verified proxy pools";
      }
    };

    await runWithConcurrency(
      toVerify,
      20,
      async ({ entry, parsed }) => {
        if (next.cancelRequested) return;
        const tcp = await tcpPrecheck(parsed.proxyUrl, 3500);
        const r = tcp.ok
          ? await probeProxyMultiPass(parsed.proxyUrl, 2, 6500, { requireAllPasses: true, requireStaticEgress: false })
          : { ok: false, reason: "TCP connect failed/timeout" };
        processed += 1;
        if (r?.ok) {
          liveQueue.push({ entry, parsed, r });
          if (liveQueue.length >= CHUNK_SIZE) {
            await flushLiveBatch();
          }
        } else {
          dead += 1;
        }
        if (processed % 5 === 0 || processed === total) {
          next.progress = total > 0 ? Math.round((processed / total) * 100) : 100;
          next.message = `Verified ${processed}/${total} (${created} live, ${dead} dead skipped)`;
          next.counts = { created, dead, skipped, failed, processed, total };
          touch(next);
        }
      },
      () => Boolean(next.cancelRequested)
    );

    await flushLiveBatch();

    if (next.cancelRequested) {
      next.status = "cancelled";
      next.message = `Stopped after ${processed}/${total} (${created} live imported, ${dead} dead skipped)`;
      next.counts = { created, dead, skipped, failed, processed, total };
      next.entries = null;
      touch(next);
      return;
    }

    if (created > 0) {
      syncHarvestedToResidentialFiles(await getProxyPools().catch(() => []));
    }

    next.progress = 100;
    next.status = "done";
    const plural = created === 1 ? "proxy" : "proxies";
    next.message = created > 0
      ? `Imported ${created} live ${plural}` + (dead ? `, skipped ${dead} dead` : "") + (skipped ? `, skipped ${skipped} duplicate` : "") + (failed ? `, failed ${failed}` : "")
      : `No live proxies imported` + (dead ? ` (skipped ${dead} dead` + (skipped ? `, ${skipped} duplicate)` : ")") : skipped ? ` (${skipped} duplicate)` : "");
    next.counts = { created, dead, skipped, failed, processed, total };
    // The entries are the bulk of the record; drop them once counted.
    next.entries = null;
    touch(next);
  } catch (err) {
    next.status = "error";
    next.message = "Import failed";
    next.error = err?.message || "Failed to import proxies";
    next.entries = null;
    touch(next);
  } finally {
    running = false;
    scheduleResultCleanup(next.id);
  }

  // A job queued behind this one starts now.
  setImmediate(drainQueue);
}

/**
 * Queue a batch import. `entries` is the already-parsed and validated list:
 * parsing stays on the client so the operator still sees a per-line format
 * error before anything is queued.
 */
export function createProxyImportJob(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0) throw new Error("Nothing to import");

  const now = new Date().toISOString();
  const jobId = randomUUID();
  getStore().set(jobId, {
    id: jobId,
    status: "queued",
    progress: 0,
    message: `0/${list.length} proxies`,
    counts: { created: 0, dead: 0, skipped: 0, failed: 0, processed: 0, total: list.length },
    error: null,
    entries: list,
    cancelRequested: false,
    createdAt: now,
    updatedAt: now,
  });

  if (typeof setImmediate === "function") setImmediate(drainQueue);
  else setTimeout(drainQueue, 0);

  return { jobId, status: "queued", total: list.length };
}

export function getProxyImportJob(jobId) {
  if (!jobId) return null;
  const job = getStore().get(jobId);
  if (!job) return null;
  // `entries` never leaves the server: it is the pasted proxy list, and a poll
  // response is not the place to echo credentials back.
  const { entries, ...rest } = job;
  return rest;
}

export function cancelProxyImportJob(jobId) {
  const job = getStore().get(jobId);
  if (!job) return false;
  if (job.status === "queued" || job.status === "running") {
    job.cancelRequested = true;
    touch(job);
  }
  return true;
}

/** Every job the dashboard may want to reattach to after a reload. */
export function listProxyImportJobs() {
  return [...getStore().values()]
    .map(({ entries, ...rest }) => rest)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
