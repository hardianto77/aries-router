"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Badge, Button, Card, CardSkeleton, Input, Modal, PageShell, Toggle } from "@/shared/components";
import { cn } from "@/shared/utils/cn";

const LOOP_OPTIONS = [
  { value: 0, label: "Manual (Once)" },
  { value: 2, label: "Every 2m (Fast)" },
  { value: 5, label: "Every 5m" },
  { value: 15, label: "Every 15m (7-Day Auto-Heal)" },
  { value: 30, label: "Every 30m" },
  { value: 60, label: "Every 1h" },
];

const STATUS_BADGE_MAP = {
  active: { variant: "success", label: "Active", dotClass: "bg-success" },
  degraded: { variant: "warning", label: "Degraded", dotClass: "bg-warning" },
  error: { variant: "error", label: "Error", dotClass: "bg-danger" },
  datacenter_blocked: { variant: "error", label: "DC Blocked", dotClass: "bg-danger" },
  proxy_flagged: { variant: "warning", label: "Flagged", dotClass: "bg-warning" },
};

const VERDICT_META = {
  valid_residential: { variant: "success", label: "Valid Pure-Residential", icon: "verified_user" },
  datacenter_blocked: { variant: "error", label: "Datacenter Blocked", icon: "dns" },
  proxy_flagged: { variant: "warning", label: "Proxy-Flagged IP", icon: "flag" },
  rotating_egress: { variant: "warning", label: "Rotating Egress", icon: "sync_problem" },
  rate_limited: { variant: "warning", label: "Rate Limited (429)", icon: "hourglass_top" },
  auth_failed: { variant: "error", label: "Proxy Auth Failed", icon: "lock" },
  tls_failed: { variant: "error", label: "TLS / AI Edge Failed", icon: "gpp_bad" },
  tcp_failed: { variant: "error", label: "TCP Unreachable", icon: "signal_wifi_off" },
  invalid_url: { variant: "error", label: "Invalid / Blocked URL", icon: "link_off" },
};

async function safeReadJson(res) {
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    const trimmed = text.trim();
    const msg = trimmed.startsWith("<")
      ? `Server/Gateway returned HTTP ${res.status} (HTML) instead of JSON. Please retry.`
      : (trimmed.slice(0, 140) || `HTTP ${res.status}`);
    return { ok: false, status: res.status, data: { error: msg } };
  }
}

function formatTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "—";
  }
}

function AsnDetailBox({ title, info }) {
  if (!info) {
    return (
      <div className="rounded-[var(--r-control)] border border-border-subtle bg-surface-2/60 p-3 text-xs">
        <div className="font-semibold text-text-main mb-1">{title}</div>
        <p className="text-text-muted">Not checked (probe stopped before ASN stage)</p>
      </div>
    );
  }
  return (
    <div className="rounded-[var(--r-control)] border border-border-subtle bg-surface-2/60 p-3 text-xs flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-text-main">{title}</span>
        <Badge variant={info.ok ? "success" : "error"} size="sm">
          {info.ok ? (info.networkClass === "mobile" ? "Mobile ISP" : "Residential") : (info.networkClass || "Blocked")}
        </Badge>
      </div>
      <div className="font-mono text-[11px] text-text-main break-all">
        {info.ip || "—"} {info.countryCode ? `· ${info.countryCode}` : ""} {info.city ? `(${info.city})` : ""}
      </div>
      <div className="text-[11px] text-text-muted truncate" title={info.isp || info.as || ""}>
        {info.isp || "Unknown ISP"} {info.as ? `· ${info.as}` : ""}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[10px] text-text-muted">
        <span className={info.hosting ? "text-danger font-medium" : ""}>
          Hosting: {info.hosting ? "Yes" : "No"}
        </span>
        <span>·</span>
        <span className={info.proxyFlagged ? "text-warning font-medium" : ""}>
          Proxy Flag: {info.proxyFlagged ? "Yes" : "No"}
        </span>
        <span>·</span>
        <span>Source: {info.source || "live"}</span>
      </div>
      {!info.ok && info.reason && (
        <div className="text-[11px] text-danger font-medium">{info.reason}</div>
      )}
    </div>
  );
}

export default function AutoHarvesterPage() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState(100);
  const [maxScan, setMaxScan] = useState(25000);
  const [loop, setLoop] = useState(15);
  const [strictNoProxyFlag, setStrictNoProxyFlag] = useState(true);
  const [customFeedsText, setCustomFeedsText] = useState("");
  const [showFeedsModal, setShowFeedsModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [distributing, setDistributing] = useState(false);
  const [probingAll, setProbingAll] = useState(false);
  const [probingId, setProbingId] = useState(null);
  const [poolFilter, setPoolFilter] = useState("all");
  const [toast, setToast] = useState(null);

  // Probe Modal state (supports both custom URL probe & per-row inspection)
  const [showProbeModal, setShowProbeModal] = useState(false);
  const [probeUrlInput, setProbeUrlInput] = useState("");
  const [probeSaveIfValid, setProbeSaveIfValid] = useState(true);
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeReport, setProbeReport] = useState(null);
  const [probeReportPoolId, setProbeReportPoolId] = useState(null);
  const [probeMapById, setProbeMapById] = useState({});

  const pollRef = useRef(null);
  const feedsInitializedRef = useRef(false);
  const loopInitializedRef = useRef(false);
  const strictInitializedRef = useRef(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/harvester", { cache: "no-store" });
      const parsed = await safeReadJson(res);
      if (parsed.ok) {
        const data = parsed.data;
        setStatus(data);
        if (!feedsInitializedRef.current && Array.isArray(data.customFeeds) && data.customFeeds.length > 0) {
          feedsInitializedRef.current = true;
          setCustomFeedsText(data.customFeeds.join("\n"));
        }
        if (!loopInitializedRef.current) {
          if (Number.isFinite(Number(data.targetCount))) setTarget(String(data.targetCount));
          if (Number.isFinite(Number(data.maxCandidates))) setMaxScan(String(data.maxCandidates));
        }
        if (!strictInitializedRef.current && typeof data.strictNoProxyFlag === "boolean") {
          strictInitializedRef.current = true;
          setStrictNoProxyFlag(data.strictNoProxyFlag);
        }
        if (!loopInitializedRef.current && Number.isFinite(Number(data.loopIntervalMinutes)) && Number(data.loopIntervalMinutes) > 0) {
          loopInitializedRef.current = true;
          setLoop(Number(data.loopIntervalMinutes));
        }
      }
    } catch {}
    finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    const intervalMs = status?.running ? 2500 : 12000;
    pollRef.current = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      loadStatus();
    }, intervalMs);
    return () => clearInterval(pollRef.current);
  }, [status?.running, loadStatus]);

  const sendAction = async (payload, setLoader, fallbackMsg) => {
    setLoader(true);
    setToast(null);
    try {
      const res = await fetch("/api/harvester", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const { ok, data } = await safeReadJson(res);
      setToast({ ok: ok && data.success !== false, msg: data.message || data.error || fallbackMsg });
      await loadStatus();
      return { ok: ok && data.success !== false, data };
    } catch (e) {
      setToast({ ok: false, msg: e?.message || fallbackMsg });
      return { ok: false, data: null };
    } finally {
      setLoader(false);
    }
  };

  const startHarvest = () => {
    const customFeeds = customFeedsText.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith("http"));
    return sendAction(
      {
        action: "start",
        target: Number(target) || 15,
        maxCandidates: Number(maxScan) || 15000,
        loopMinutes: Number(loop) || 0,
        strictNoProxyFlag,
        customFeeds,
      },
      setBusy,
      "Harvester started"
    );
  };

  const stopHarvest = () => sendAction({ action: "stop" }, setBusy, "Stopped");
  const pruneAndReverify = () => sendAction({ action: "prune", strictNoProxyFlag }, setPruning, "Prune started");
  const handleStrictToggle = async (nextVal) => {
    const val = Boolean(nextVal);
    strictInitializedRef.current = true;
    setStrictNoProxyFlag(val);
    setToast(null);
    try {
      const res = await fetch("/api/harvester", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-config", strictNoProxyFlag: val }),
      });
      const { ok, data } = await safeReadJson(res);
      setToast({
        ok: ok && data.success !== false,
        msg: data?.message || data?.error || (val ? "Anti-429 ON: Datacenter & flagged blocked" : "Anti-429 OFF: Datacenter & flagged allowed"),
      });
      await loadStatus();
    } catch (e) {
      setToast({ ok: false, msg: e?.message || "Failed to update Anti-429 setting" });
    }
  };
  const distributeFairly = () => sendAction({ action: "distribute", strictNoProxyFlag }, setDistributing, "Distributed fairly");

  const probeAllPools = async () => {
    setProbingAll(true);
    setToast(null);
    try {
      const res = await fetch("/api/harvester", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "probe-all", strictNoProxyFlag }),
      });
      const { ok, data } = await safeReadJson(res);
      if (ok && Array.isArray(data.results)) {
        const nextMap = {};
        for (const r of data.results) {
          if (r?.id && r?.probe) nextMap[r.id] = r.probe;
        }
        setProbeMapById((prev) => ({ ...prev, ...nextMap }));
      }
      setToast({
        ok: ok && data.success !== false && (data.summary?.failed ?? 0) === 0,
        msg: data.message || data.error || "Probe validation finished",
      });
      await loadStatus();
    } catch (e) {
      setToast({ ok: false, msg: e?.message || "Batch probe failed" });
    } finally {
      setProbingAll(false);
    }
  };

  const probeOnePool = async (pool, openReport = false) => {
    if (!pool?.id) return;
    setProbingId(pool.id);
    setToast(null);
    try {
      const res = await fetch("/api/harvester", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "probe",
          poolId: pool.id,
          strictNoProxyFlag,
        }),
      });
      const { ok, data } = await safeReadJson(res);
      if (ok && data.probe) {
        setProbeMapById((prev) => ({ ...prev, [pool.id]: data.probe }));
        if (openReport) {
          setProbeReport(data.probe);
          setProbeReportPoolId(pool.id);
          setShowProbeModal(true);
        }
      }
      setToast({
        ok: ok && Boolean(data?.probe?.ok),
        msg: data.message || data.error || "Probe completed",
      });
      await loadStatus();
    } catch (e) {
      setToast({ ok: false, msg: e?.message || "Probe failed" });
    } finally {
      setProbingId(null);
    }
  };

  const runCustomProbe = async (e) => {
    if (e) e.preventDefault();
    const url = probeUrlInput.trim();
    if (!url) return;
    setProbeLoading(true);
    setProbeReport(null);
    setProbeReportPoolId(null);
    try {
      const res = await fetch("/api/harvester", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "probe",
          proxyUrl: url,
          strictNoProxyFlag,
          saveIfValid: probeSaveIfValid,
        }),
      });
      const { ok, data } = await safeReadJson(res);
      if (data?.probe) {
        setProbeReport(data.probe);
        if (data.pool?.id) {
          setProbeReportPoolId(data.pool.id);
          setProbeMapById((prev) => ({ ...prev, [data.pool.id]: data.probe }));
        }
      }
      if (data?.saved) {
        setToast({ ok: true, msg: data.message || "Proxy validated and saved to 7-Day pool" });
        await loadStatus();
      } else if (!ok) {
        setToast({ ok: false, msg: data?.error || "Probe request failed" });
      }
    } catch (err) {
      setToast({ ok: false, msg: err?.message || "Probe request failed" });
    } finally {
      setProbeLoading(false);
    }
  };

  const openCustomProbeModal = () => {
    setProbeReport(null);
    setProbeReportPoolId(null);
    setShowProbeModal(true);
  };

  const openPoolProbeReport = (pool) => {
    const existing = probeMapById[pool.id];
    if (existing) {
      setProbeReport(existing);
      setProbeReportPoolId(pool.id);
      setShowProbeModal(true);
    } else {
      probeOnePool(pool, true);
    }
  };

  const deleteOne = async (id) => {
    try {
      await fetch(`/api/proxy-pools/${encodeURIComponent(id)}`, { method: "DELETE" });
      await loadStatus();
    } catch {}
  };

  const pools = useMemo(
    () => (Array.isArray(status?.harvestedPools) ? status.harvestedPools : []),
    [status?.harvestedPools]
  );

  const activePoolsCount = useMemo(
    () => status?.activeCount ?? pools.filter((p) => p.isActive !== false && p.testStatus === "active").length,
    [status?.activeCount, pools]
  );

  const erroredPoolsCount = useMemo(
    () => status?.erroredCount ?? pools.filter((p) => p.isActive === false || p.testStatus !== "active").length,
    [status?.erroredCount, pools]
  );

  const filteredPools = useMemo(() => {
    if (poolFilter === "active") return pools.filter((p) => p.isActive !== false && p.testStatus === "active");
    if (poolFilter === "issues") return pools.filter((p) => p.isActive === false || p.testStatus !== "active");
    return pools;
  }, [pools, poolFilter]);

  if (loading && !status) {
    return (
      <PageShell width="content">
        <div className="flex flex-col gap-4">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      </PageShell>
    );
  }

  const running = Boolean(status?.running);
  const lastAdded = status?.lastAdded ?? 0;
  const lastTested = status?.lastTested ?? 0;
  const targetCount = status?.targetCount ?? target;
  const verdictInfo = probeReport ? (VERDICT_META[probeReport.verdict] || VERDICT_META.tls_failed) : null;

  return (
    <PageShell width="content">
      <div className="grid grid-cols-1 items-start gap-4 sm:gap-5 lg:grid-cols-[minmax(18rem,0.85fr)_minmax(0,1.65fr)] lg:gap-6">
        {/* Header Bar */}
        <div className="flex flex-col gap-3 border-b border-border-subtle pb-4 lg:col-span-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-text-main sm:text-2xl">Proxy Harvest</h1>
              <Badge variant={running ? "success" : "default"} size="sm" dot>
                {running ? "7-Day Auto-Heal" : "Idle"}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-text-muted sm:text-sm">
              2/2 TLS + Dual-ASN pure-residential gate, 7-Day TTL lifecycle, multi-strike grace, and live probe validation.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
            <Button
              size="sm"
              variant="primary"
              icon="network_check"
              onClick={probeAllPools}
              loading={probingAll}
              disabled={running || Boolean(probingId) || pools.length === 0}
              className="w-full sm:w-auto"
              title="Run live 2/2 TLS + Dual-ASN validation probe on all 7-Day pool proxies"
            >
              Probe All
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="troubleshoot"
              onClick={openCustomProbeModal}
              className="w-full sm:w-auto"
              title="Validate any custom proxy URL with 2/2 TLS + Dual-ASN check"
            >
              Probe Proxy
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="balance"
              onClick={distributeFairly}
              loading={distributing}
              disabled={running || probingAll}
              className="w-full sm:w-auto"
            >
              Distribute
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="cleaning_services"
              onClick={pruneAndReverify}
              loading={pruning}
              disabled={running || probingAll}
              className="w-full sm:w-auto"
            >
              Prune &amp; Re-Verify
            </Button>
            <Link href="/dashboard/proxy-pools" className="col-span-2 sm:col-span-1">
              <Button size="sm" variant="secondary" icon="route" className="w-full sm:w-auto">
                View Pools ({status?.totalPoolsCount ?? pools.length})
              </Button>
            </Link>
          </div>
        </div>

        {toast && (
          <div
            role="status"
            className={cn(
              "lg:col-span-2 flex items-center justify-between gap-2 rounded-[var(--r-control)] border px-3.5 py-2.5 text-xs sm:text-sm",
              toast.ok
                ? "border-success/30 bg-success/10 text-success"
                : "border-danger/30 bg-danger/10 text-danger"
            )}
          >
            <span className="min-w-0 break-words">{toast.msg}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss notification"
            >
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
        )}

        {/* Left Column: Harvester Worker Controller + Metrics */}
        <div className="flex min-w-0 flex-col gap-4 sm:gap-5 lg:col-start-1 lg:row-start-2">
          <Card padding="sm" className="flex flex-col gap-4 sm:p-5">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className={cn(
                  "flex size-10 shrink-0 items-center justify-center rounded-[var(--r-control)] border",
                  running
                    ? "border-success/30 bg-success/10 text-success"
                    : "border-border-subtle bg-surface-2 text-text-muted"
                )}
              >
                <span className={cn("material-symbols-outlined text-[22px]", running && "animate-spin")}>
                  {running ? "sync" : "travel_explore"}
                </span>
              </div>
              <div className="min-w-0 flex flex-col">
                <span className="text-sm font-semibold text-text-main">Harvester Worker</span>
                <span className="text-xs text-text-muted truncate mt-0.5" title={status?.lastMessage || ""}>
                  {status?.lastMessage || "Ready to maintain 7-Day pure-residential proxies"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
              <div className="flex items-center justify-between gap-2 rounded-[var(--r-control)] border border-border-subtle bg-bg/60 px-3 py-2">
                <label htmlFor="harv-target" className="text-text-muted font-mono">Target</label>
                <input
                  id="harv-target"
                  type="number"
                  min="1"
                  max="8000"
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  disabled={running}
                  className="w-16 rounded-[var(--r-chip)] border border-border-subtle bg-surface-2 px-2 py-1 text-center font-mono text-xs text-text-main disabled:opacity-40"
                />
              </div>
              <div className="flex items-center justify-between gap-2 rounded-[var(--r-control)] border border-border-subtle bg-bg/60 px-3 py-2">
                <label htmlFor="harv-scan" className="text-text-muted font-mono">Max Scan</label>
                <input
                  id="harv-scan"
                  type="number"
                  min="50"
                  max="45000"
                  step="500"
                  value={maxScan}
                  onChange={(e) => setMaxScan(e.target.value)}
                  disabled={running}
                  className="w-20 rounded-[var(--r-chip)] border border-border-subtle bg-surface-2 px-2 py-1 text-center font-mono text-xs text-text-main disabled:opacity-40"
                />
              </div>
              <div className="sm:col-span-2 flex items-center justify-between gap-2 rounded-[var(--r-control)] border border-border-subtle bg-bg/60 px-3 py-2">
                <label htmlFor="harv-schedule" className="text-text-muted font-mono shrink-0">Schedule</label>
                <select
                  id="harv-schedule"
                  value={loop}
                  onChange={(e) => setLoop(Number(e.target.value))}
                  disabled={running}
                  className="min-w-0 max-w-full rounded-[var(--r-chip)] border border-border-subtle bg-surface-2 px-2 py-1 font-mono text-xs text-text-main disabled:opacity-40"
                >
                  {LOOP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 text-xs pt-2 border-t border-border-subtle">
              <div className="flex flex-col min-w-0">
                <span className="text-text-muted">Block Proxy-Flagged IPs (Anti-429)</span>
                <span className="text-[10px] text-text-muted/70">
                  {strictNoProxyFlag
                    ? "ON: Datacenter & proxy-flagged blocked (Pure Residential only)"
                    : "OFF: Datacenter & proxy-flagged allowed into pool"}
                </span>
              </div>
              <Toggle checked={strictNoProxyFlag} onChange={handleStrictToggle} disabled={running || pruning || distributing || probingAll} />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border-subtle">
              <Button
                size="sm"
                variant="secondary"
                icon="dynamic_feed"
                onClick={() => setShowFeedsModal(true)}
              >
                Custom Feeds{status?.customFeeds?.length ? ` (${status.customFeeds.length})` : ""}
              </Button>
              {running ? (
                <Button size="sm" variant="danger" icon="stop" onClick={stopHarvest} loading={busy}>
                  Stop
                </Button>
              ) : (
                <Button size="sm" icon="play_circle" onClick={startHarvest} loading={busy}>
                  Start
                </Button>
              )}
            </div>
          </Card>

          <div className="grid grid-cols-2 gap-3">
            <Card padding="xs" className="p-3.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">7-Day Active Pool</span>
              <div className="mt-1 flex flex-wrap items-baseline gap-1.5 tabular-nums">
                <span className="text-lg font-semibold text-success">{activePoolsCount}</span>
                <span className="text-xs text-text-muted">/ {targetCount}</span>
                {erroredPoolsCount > 0 && (
                  <span className="text-[11px] font-medium text-warning">+{erroredPoolsCount} issue</span>
                )}
              </div>
            </Card>
            <Card padding="xs" className="p-3.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">Cycle Tested</span>
              <div className="text-lg font-semibold mt-1 tabular-nums text-text-main">
                {lastTested} <span className="text-xs font-normal text-text-muted">cands</span>
              </div>
            </Card>
            <Card padding="xs" className="p-3.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">DC / Flag Blocked</span>
              <div className="text-lg font-semibold mt-1 tabular-nums text-warning">
                {status?.lastDatacenterBlocked ?? 0}
              </div>
            </Card>
            <Card padding="xs" className="p-3.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-muted">Cooldown / Avg</span>
              <div className="text-lg font-semibold mt-1 tabular-nums text-text-main">
                {status?.cooldownCount ?? 0}{" "}
                <span className="text-xs font-normal text-text-muted">
                  / {status?.avgLatencyMs ? `${status.avgLatencyMs}ms` : "—"}
                </span>
              </div>
            </Card>
          </div>
        </div>

        {/* Right Column: Surviving 7-Day Residential Pool + Run History */}
        <div className="flex min-w-0 flex-col gap-4 sm:gap-5 lg:col-start-2 lg:row-start-2">
          <Card className="overflow-hidden" padding="none">
            <div className="border-b border-border-subtle px-3.5 py-3 sm:px-4 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  7-Day Pure-Residential Pool
                </span>
                <Badge variant="default" size="sm" className="font-mono">
                  {pools.length}
                </Badge>
                <span className="text-[11px] text-text-muted">
                  Cred: {status?.credentialedCount ?? 0} · Pub: {status?.publicCount ?? 0} · +{lastAdded} new · 2/2 TLS
                </span>
              </div>

              <div className="flex items-center gap-1 rounded-[var(--r-control)] bg-surface-2 p-1 self-start sm:self-auto">
                {[
                  { id: "all", label: `All (${pools.length})` },
                  { id: "active", label: `Active (${activePoolsCount})` },
                  { id: "issues", label: `Issues (${erroredPoolsCount})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPoolFilter(tab.id)}
                    aria-pressed={poolFilter === tab.id}
                    className={cn(
                      "rounded-[var(--r-chip)] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap",
                      poolFilter === tab.id
                        ? "bg-surface text-text-main shadow-sm"
                        : "text-text-muted hover:text-text-main"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredPools.length === 0 ? (
              <div className="p-8 text-center text-xs text-text-muted">
                {running
                  ? "Scanning feeds for brand-new pure-residential proxies..."
                  : poolFilter !== "all" && pools.length > 0
                    ? "No proxies match this filter."
                    : <>No fresh proxies yet. Click <span className="font-semibold text-text-main">Start</span> or <span className="font-semibold text-text-main">Probe Proxy</span> to add &amp; validate proxies.</>}
              </div>
            ) : (
              <div className="divide-y divide-border-subtle max-h-[30rem] overflow-y-auto custom-scrollbar">
                {filteredPools.map((p) => {
                  const st = STATUS_BADGE_MAP[p.testStatus] || (p.isActive ? STATUS_BADGE_MAP.active : STATUS_BADGE_MAP.error);
                  const isProbingRow = probingId === p.id;
                  const hasProbeReport = Boolean(probeMapById[p.id]);

                  return (
                    <div
                      key={p.id}
                      className="flex flex-col gap-2.5 px-3.5 py-3 sm:px-4 sm:flex-row sm:items-center sm:justify-between hover:bg-surface-2/40 transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                          <span className={cn("size-2 rounded-full shrink-0", st.dotClass)} />
                          <code className="font-mono text-xs font-medium text-text-main truncate max-w-full" title={p.proxyUrl}>
                            {p.proxyUrl}
                          </code>
                          <Badge variant={st.variant} size="sm">
                            {st.label}
                          </Badge>
                          <Badge variant="success" size="sm">
                            {p.networkClass === "mobile" ? "Mobile ISP" : "Residential"}
                          </Badge>
                          <Badge variant={p.sourceKind === "credentialed_isp" ? "primary" : "default"} size="sm">
                            {p.sourceKind === "credentialed_isp" ? "Cred/Static" : "Public Feed"}
                          </Badge>
                          {p.countryCode && (
                            <span className="rounded-[var(--r-chip)] bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-text-main">
                              {p.countryCode}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 truncate text-[11px] text-text-muted">
                          Egress: <span className="font-mono">{p.egressIp || "—"}</span> · {p.isp || "Unknown ISP"}{" "}
                          {p.asn ? `(${p.asn})` : ""} · Stab: {p.stabilityPct ?? 100}%
                        </p>
                        {p.lastError && (
                          <p className="mt-0.5 truncate text-[11px] text-danger" title={p.lastError}>
                            {p.lastError}
                            {p.consecutiveFailures > 0 ? ` (strikes: ${p.consecutiveFailures})` : ""}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0 font-mono text-xs border-t border-border-subtle pt-2 sm:border-0 sm:pt-0">
                        <div className="flex items-center gap-2">
                          <span className="text-text-main tabular-nums">{p.latencyMs ? `${p.latencyMs}ms` : "—"}</span>
                          {p.jitterMs != null && (
                            <span className="text-text-muted text-[11px] tabular-nums">&plusmn;{p.jitterMs}ms</span>
                          )}
                          <span className="text-success text-[11px] tabular-nums" title="Remaining in 7-Day window">
                            {p.remainingDays != null ? `${p.remainingDays}d` : "7d"}
                          </span>
                          <Badge variant="default" size="sm">{p.consecutiveOk || 1}x ok</Badge>
                        </div>

                        <div className="flex items-center gap-1">
                          <Button
                            size="xs"
                            variant={hasProbeReport ? "secondary" : "outline"}
                            icon="network_check"
                            onClick={() => probeOnePool(p, false)}
                            loading={isProbingRow}
                            disabled={probingAll || (Boolean(probingId) && !isProbingRow)}
                            title="Run live 2/2 TLS + Dual-ASN probe on this proxy"
                          >
                            Probe
                          </Button>
                          {hasProbeReport && (
                            <button
                              type="button"
                              onClick={() => openPoolProbeReport(p)}
                              className="rounded-[var(--r-chip)] p-1 text-text-muted hover:bg-surface-2 hover:text-primary transition-colors cursor-pointer"
                              title="View detailed probe report"
                              aria-label="View detailed probe report"
                            >
                              <span className="material-symbols-outlined text-[16px]">troubleshoot</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => deleteOne(p.id)}
                            className="rounded-[var(--r-chip)] p-1 text-text-muted hover:bg-danger/10 hover:text-danger transition-colors cursor-pointer"
                            title="Delete proxy"
                            aria-label="Delete proxy"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {status?.history?.length > 0 && (
            <Card padding="sm" className="sm:p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-text-muted mb-3">
                Recent Harvest Runs
              </div>
              <div className="divide-y divide-border-subtle font-mono text-xs">
                {status.history.map((h, i) => (
                  <div key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="text-text-muted tabular-nums">{formatTime(h.at)}</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-success font-medium tabular-nums">+{h.added} live</span>
                      <span className="text-text-muted">· {h.retained ?? 0} retained</span>
                      <span className="text-text-muted tabular-nums">· {h.tested} tested</span>
                      <span className="text-warning tabular-nums">· {h.datacenterBlocked ?? 0} DC blocked</span>
                      <span className="text-text-muted tabular-nums">· {h.pruned ?? 0} pruned</span>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>

      {/* Probe & Validate Proxy Modal */}
      <Modal
        isOpen={showProbeModal}
        onClose={() => setShowProbeModal(false)}
        title="Probe & Validate Proxy"
        size="lg"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-text-muted">
              Validates TCP + 2/2 HTTPS TLS + AI Edge 204 + Static Egress + Dual-ASN
            </span>
            <div className="flex items-center gap-2">
              {probeReportPoolId && (
                <Button
                  size="sm"
                  variant="outline"
                  icon="refresh"
                  onClick={() => {
                    const targetPool = pools.find((x) => x.id === probeReportPoolId);
                    if (targetPool) probeOnePool(targetPool, true);
                  }}
                  loading={Boolean(probeReportPoolId && probingId === probeReportPoolId)}
                >
                  Re-Probe
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => setShowProbeModal(false)}>
                Close
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-4 text-xs">
          <form onSubmit={runCustomProbe} className="flex flex-col gap-3">
            <Input
              label="Proxy URL to Validate"
              icon="troubleshoot"
              placeholder="socks5://user:pass@ip:port or http://ip:port or ip:port:user:pass"
              value={probeUrlInput}
              onChange={(e) => setProbeUrlInput(e.target.value)}
              disabled={probeLoading}
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <Toggle checked={probeSaveIfValid} onChange={setProbeSaveIfValid} disabled={probeLoading} size="sm" />
                <span className="text-text-muted">Auto-save to 7-Day Pool if valid Pure-Residential</span>
              </div>
              <Button
                type="submit"
                size="sm"
                icon="network_check"
                loading={probeLoading}
                disabled={!probeUrlInput.trim()}
                className="w-full sm:w-auto"
              >
                Run Deep Probe
              </Button>
            </div>
          </form>

          {probeReport && verdictInfo && (
            <div className="flex flex-col gap-3 rounded-[var(--r-control)] border border-border-subtle bg-bg/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={cn(
                      "material-symbols-outlined text-[20px]",
                      probeReport.ok ? "text-success" : "text-danger"
                    )}
                  >
                    {verdictInfo.icon}
                  </span>
                  <div className="min-w-0">
                    <div className="font-semibold text-text-main text-sm truncate">
                      {probeReport.proxyUrl || "Probe Result"}
                    </div>
                    <div className={cn("text-xs", probeReport.ok ? "text-success" : "text-danger")}>
                      {probeReport.reason}
                    </div>
                  </div>
                </div>
                <Badge variant={verdictInfo.variant} size="md">
                  {verdictInfo.label}
                </Badge>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono">
                <div className="rounded-[var(--r-chip)] border border-border-subtle bg-surface p-2">
                  <div className="text-[10px] uppercase text-text-muted">TCP Connect</div>
                  <div className="mt-0.5 font-semibold text-text-main">
                    {probeReport.tcpMs != null ? `${probeReport.tcpMs}ms` : "—"}
                  </div>
                </div>
                <div className="rounded-[var(--r-chip)] border border-border-subtle bg-surface p-2">
                  <div className="text-[10px] uppercase text-text-muted">Avg Latency</div>
                  <div className="mt-0.5 font-semibold text-text-main">
                    {probeReport.latencyMs != null ? `${probeReport.latencyMs}ms` : "—"}
                  </div>
                </div>
                <div className="rounded-[var(--r-chip)] border border-border-subtle bg-surface p-2">
                  <div className="text-[10px] uppercase text-text-muted">Jitter</div>
                  <div className="mt-0.5 font-semibold text-text-main">
                    {probeReport.jitterMs != null ? `±${probeReport.jitterMs}ms` : "—"}
                  </div>
                </div>
                <div className="rounded-[var(--r-chip)] border border-border-subtle bg-surface p-2">
                  <div className="text-[10px] uppercase text-text-muted">Egress IP</div>
                  <div className="mt-0.5 font-semibold text-text-main truncate">
                    {probeReport.egressIp || "—"}
                  </div>
                </div>
              </div>

              {Array.isArray(probeReport.passes) && probeReport.passes.length > 0 && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {probeReport.passes.map((pass) => (
                    <div
                      key={pass.pass}
                      className="flex items-center justify-between gap-2 rounded-[var(--r-chip)] border border-border-subtle bg-surface px-2.5 py-2 font-mono text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-text-main">Pass {pass.pass}/2</span>
                        <span className="text-text-muted ml-2 truncate">
                          {pass.egressIp ? `${pass.egressIp}` : pass.reason || "Failed"}
                        </span>
                      </div>
                      <Badge variant={pass.ok ? "success" : "error"} size="sm">
                        {pass.ok ? `${pass.latencyMs}ms` : "Fail"}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <AsnDetailBox title="Ingress IP ASN" info={probeReport.asn?.ingress} />
                <AsnDetailBox title="Egress IP ASN" info={probeReport.asn?.egress} />
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Custom Feeds Modal */}
      <Modal
        isOpen={showFeedsModal}
        onClose={() => setShowFeedsModal(false)}
        title="Custom Proxy Feeds"
        size="md"
        footer={<Button onClick={() => setShowFeedsModal(false)}>Done</Button>}
      >
        <div className="flex flex-col gap-3 text-xs">
          <p className="text-sm font-semibold text-text-main">Custom Feed URLs</p>
          <p className="text-text-muted leading-relaxed">
            Add your own Static Residential / credentialed ISP or raw proxy list URLs (one URL per line). Every candidate passes 2/2 HTTPS TLS checks + dual-ASN pure-residential verification + 429 cooldown gating.
          </p>
          <textarea
            value={customFeedsText}
            onChange={(e) => setCustomFeedsText(e.target.value)}
            placeholder={"https://example.com/static-isp-proxies.txt"}
            rows={6}
            className="w-full rounded-[var(--r-control)] border border-border-subtle bg-surface-2 p-3 font-mono text-xs text-text-main focus:border-primary focus:outline-none resize-none"
          />
        </div>
      </Modal>
    </PageShell>
  );
}
