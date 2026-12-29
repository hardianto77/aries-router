"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import PublicShell from "./PublicShell";
import { cn } from "@/shared/utils/cn";

const PERIODS = [
  { key: "24h", label: "24h" },
  { key: "7d", label: "7d" },
  { key: "30d", label: "30d" },
  { key: "all", label: "All" },
];

const SESSION_STORAGE_KEY = "aries_public_usage_key";

function formatNumber(n) {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatUsd(val) {
  const num = Number(val) || 0;
  if (num === 0) return "$0.00";
  if (num < 0.01) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(2)}`;
}

function formatPct(val) {
  if (typeof val !== "number" || Number.isNaN(val)) return "—";
  return `${val.toFixed(val % 1 === 0 ? 0 : 2)}%`;
}

function formatTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function QuotaCard({ keyInfo }) {
  if (!keyInfo) return null;
  const kind = keyInfo.limitKind || "tokens";
  let used = 0, limit = 0, label = "Token Volume", fmt = formatNumber;
  if (kind === "cost") {
    used = Number(keyInfo.spentToday) || 0;
    limit = Number(keyInfo.dailyCostLimit) || 0;
    label = "Daily USD Spend";
    fmt = formatUsd;
  } else if (kind === "requests") {
    used = Number(keyInfo.usedRequests) || 0;
    limit = Number(keyInfo.requestLimit) || 0;
    label = "Request Count";
    fmt = formatNumber;
  } else {
    used = Number(keyInfo.usedTokens) || 0;
    limit = Number(keyInfo.tokenLimit) || 0;
    label = "Token Volume";
    fmt = formatNumber;
  }

  const pctUsed = limit > 0 ? Math.min(100, Math.round((used / limit) * 1000) / 10) : 0;
  const barTone = pctUsed >= 90 ? "bg-danger" : pctUsed >= 70 ? "bg-warning" : "bg-primary";

  return (
    <div className="rounded-xl border border-border bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-text-muted">
          <span className="material-symbols-outlined text-[16px] text-primary">
            {kind === "cost" ? "payments" : kind === "requests" ? "bolt" : "data_usage"}
          </span>
          <span>Quota ({label})</span>
        </div>
        <span className="font-mono text-xs text-text-main">
          {limit > 0 ? `${fmt(used)} / ${fmt(limit)} (${pctUsed}%)` : `${fmt(used)} used · Unlimited`}
        </span>
      </div>
      {limit > 0 && (
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-surface-2">
          <div className={cn("h-full rounded-full transition-all", barTone)} style={{ width: `${pctUsed}%` }} />
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono text-text-muted">
        <span>Reset: <strong className="text-text-main capitalize">{keyInfo.resetInterval || "never"}</strong></span>
        <span>RPM: <strong className="text-text-main">{keyInfo.rpmLimit > 0 ? keyInfo.rpmLimit : "∞"}</strong></span>
        <span>TPM: <strong className="text-text-main">{keyInfo.tpmLimit > 0 ? formatNumber(keyInfo.tpmLimit) : "∞"}</strong></span>
        <span>
          Models:{" "}
          <strong className="text-text-main">
            {keyInfo.isWildcardModels ? "All models" : `${keyInfo.allowedModelsCount} allowed`}
          </strong>
        </span>
      </div>
    </div>
  );
}

function TimelineChart({ timeline, period }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const maxReq = useMemo(
    () => Math.max(1, ...timeline.map((b) => (b.ok || 0) + (b.errors || 0))),
    [timeline]
  );
  const active = hoverIdx !== null ? timeline[hoverIdx] : null;

  return (
    <div className="rounded-xl border border-border bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-text-main">Request Activity</h3>
          <p className="text-xs text-text-muted">
            {period === "24h" ? "Hourly breakdown over the last 24 hours" : `Daily breakdown (${period})`}
          </p>
        </div>
        <div className="text-[11px] font-mono text-text-muted min-h-[18px]">
          {active ? (
            <span>
              <strong className="text-text-main">{active.bucket}</strong> ·{" "}
              <span className="text-success">{active.ok} ok</span> /{" "}
              <span className={active.errors > 0 ? "text-danger" : "text-text-muted"}>{active.errors} err</span>
              {" · "}{formatNumber(active.tokens)} tok
            </span>
          ) : (
            <span className="inline-flex items-center gap-3">
              <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-success" />OK</span>
              <span className="inline-flex items-center gap-1"><span className="size-2 rounded-sm bg-danger" />Error</span>
            </span>
          )}
        </div>
      </div>

      <div
        className="flex items-end gap-1 sm:gap-1.5 h-36 sm:h-44 w-full"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {timeline.map((b, i) => {
          const total = (b.ok || 0) + (b.errors || 0);
          const heightPct = total > 0 ? Math.max(8, (total / maxReq) * 100) : 3;
          const errPct = total > 0 ? (b.errors / total) * 100 : 0;
          const okPct = total > 0 ? 100 - errPct : 0;
          const isActive = hoverIdx === i;
          return (
            <button
              key={b.bucket || i}
              type="button"
              onMouseEnter={() => setHoverIdx(i)}
              onFocus={() => setHoverIdx(i)}
              onClick={() => setHoverIdx(isActive ? null : i)}
              className="flex-1 flex flex-col justify-end h-full min-w-[4px] group cursor-pointer focus:outline-none"
              aria-label={`${b.bucket}: ${b.ok} ok, ${b.errors} errors`}
            >
              <div
                className={cn(
                  "w-full rounded-t-[3px] overflow-hidden flex flex-col justify-end transition-all",
                  total === 0 ? "bg-surface-3 opacity-50" : isActive ? "ring-1 ring-primary" : "opacity-90 group-hover:opacity-100"
                )}
                style={{ height: `${heightPct}%` }}
              >
                {b.errors > 0 && <div className="w-full bg-danger" style={{ height: `${errPct}%` }} />}
                {b.ok > 0 && <div className="w-full bg-success" style={{ height: `${okPct}%` }} />}
              </div>
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-text-subtle">
        <span>{timeline[0]?.label || ""}</span>
        <span>{timeline[Math.floor(timeline.length / 2)]?.label || ""}</span>
        <span>{timeline[timeline.length - 1]?.label || ""}</span>
      </div>
    </div>
  );
}

export default function UsageView() {
  const [inputKey, setInputKey] = useState("");
  const [activeKey, setActiveKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [period, setPeriod] = useState("7d");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const fetchUsage = useCallback(async (keyValue, targetPeriod = period) => {
    const trimmed = String(keyValue || "").trim();
    if (!trimmed) {
      setError("Please enter an API key from Endpoint & Key.");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/public/usage?period=${encodeURIComponent(targetPeriod)}`, {
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${trimmed}`,
          Accept: "application/json",
        },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error?.message || `Lookup failed (HTTP ${res.status})`;
        setError(msg);
        if (res.status === 401) setData(null);
        return;
      }
      setData(json);
      setActiveKey(trimmed);
      try {
        sessionStorage.setItem(SESSION_STORAGE_KEY, trimmed);
      } catch {}
    } catch (e) {
      setError(e?.message || "Network error while checking API usage.");
    } finally {
      setLoading(false);
    }
  }, [period]);

  // Restore last checked key within current browser tab session only.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (saved) {
        setInputKey(saved);
        fetchUsage(saved, "7d");
      }
    } catch {}
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSubmit = (e) => {
    e.preventDefault();
    fetchUsage(inputKey, period);
  };

  const handlePeriodChange = (p) => {
    setPeriod(p);
    if (activeKey) fetchUsage(activeKey, p);
  };

  const handleClear = () => {
    setInputKey("");
    setActiveKey("");
    setData(null);
    setError("");
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {}
  };

  const summary = data?.summary;
  const keyInfo = data?.key;

  const refreshBtn = activeKey ? (
    <button
      type="button"
      onClick={() => fetchUsage(activeKey, period)}
      disabled={loading}
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 sm:px-3 text-xs font-medium text-text-muted hover:border-primary/40 hover:text-text-main transition-colors cursor-pointer shrink-0 disabled:opacity-60"
    >
      <span className={cn("material-symbols-outlined text-[15px]", loading && "animate-spin")}>
        refresh
      </span>
      <span className="hidden sm:inline">Refresh</span>
    </button>
  ) : null;

  return (
    <PublicShell activeTab="usage" subtitle="api usage" headerRight={refreshBtn}>
      <div className="space-y-6">
        {/* Hero & Key Form */}
        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-7">
          <div className="space-y-2.5 max-w-2xl">

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-text-main">
              Check API Key Usage
            </h1>
            <p className="text-sm text-text-muted">
              Paste your Bearer API key created in Endpoint &amp; Key to view quota, token usage, cost, model breakdown, and recent requests. Keys are never placed in the URL.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1 min-w-0">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-text-muted">
                key
              </span>
              <input
                type={showKey ? "text" : "password"}
                value={inputKey}
                onChange={(e) => setInputKey(e.target.value)}
                placeholder="sk-..."
                autoComplete="off"
                spellCheck="false"
                className="w-full rounded-xl border border-border bg-surface-2 py-2.5 pl-10 pr-10 font-mono text-sm text-text-main placeholder:text-text-subtle focus:border-primary focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? "Hide API key" : "Show API key"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-text-muted hover:text-text-main cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {showKey ? "lock" : "visibility"}
                </span>
              </button>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                type="submit"
                disabled={loading}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-primary-hover transition-colors cursor-pointer disabled:opacity-60"
              >
                <span className={cn("material-symbols-outlined text-[18px]", loading && "animate-spin")}>
                  {loading ? "refresh" : "search"}
                </span>
                <span>{loading ? "Checking..." : "Check Usage"}</span>
              </button>
              {(data || inputKey) && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="inline-flex items-center justify-center rounded-xl border border-border bg-surface-2 px-3 py-2.5 text-xs font-medium text-text-muted hover:text-text-main transition-colors cursor-pointer"
                  title="Clear key"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              )}
            </div>
          </form>

          {error && (
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-xs text-danger">
              <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">error</span>
              <span>{error}</span>
            </div>
          )}
        </section>

        {/* Loaded Results */}
        {data && keyInfo && summary && (
          <>
            {/* Key Identity + Period Selector */}
            <section className="rounded-xl border border-border bg-surface p-4 sm:p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-text-main truncate">{keyInfo.name}</h2>
                  <span className="font-mono text-xs rounded border border-border bg-surface-2 px-2 py-0.5 text-text-muted">
                    {keyInfo.maskedKey}
                  </span>
                  {keyInfo.isExpired ? (
                    <span className="rounded-full border border-danger/30 bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger">
                      Expired
                    </span>
                  ) : keyInfo.isActive ? (
                    <span className="rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">
                      Active
                    </span>
                  ) : (
                    <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[11px] font-medium text-warning">
                      Disabled
                    </span>
                  )}
                </div>
                <p className="text-xs font-mono text-text-muted">
                  Last used: {formatTime(summary.lastUsedAt)}
                  {keyInfo.expiresAt ? ` · Expires: ${formatTime(keyInfo.expiresAt)}` : ""}
                </p>
              </div>

              <div className="inline-flex self-start sm:self-auto rounded-lg border border-border bg-surface-2 p-0.5 shrink-0">
                {PERIODS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => handlePeriodChange(p.key)}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-xs font-mono font-medium transition-colors cursor-pointer",
                      period === p.key
                        ? "bg-primary text-white shadow-sm"
                        : "text-text-muted hover:text-text-main"
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </section>

            <QuotaCard keyInfo={keyInfo} />

            {/* KPI Cards */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="text-xs text-text-muted">Requests ({period})</div>
                <div className="mt-1.5 text-2xl font-bold font-mono text-text-main">
                  {formatNumber(summary.requests)}
                </div>
                <div className="mt-1 text-[11px] font-mono text-text-subtle">
                  <span className="text-success">{formatNumber(summary.ok)} ok</span> ·{" "}
                  <span className={summary.errors > 0 ? "text-danger" : ""}>{formatNumber(summary.errors)} err</span>
                </div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="text-xs text-text-muted">Success Rate</div>
                <div className="mt-1.5 text-2xl font-bold font-mono text-success">
                  {formatPct(summary.successRate)}
                </div>
                <div className="mt-1 text-[11px] font-mono text-text-subtle">
                  {summary.cancelled > 0 ? `${summary.cancelled} cancelled (499)` : "No cancelled"}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="text-xs text-text-muted">Total Tokens</div>
                <div className="mt-1.5 text-2xl font-bold font-mono text-text-main">
                  {formatNumber(summary.totalTokens)}
                </div>
                <div className="mt-1 text-[11px] font-mono text-text-subtle">
                  In {formatNumber(summary.promptTokens)} · Out {formatNumber(summary.completionTokens)}
                </div>
              </div>
              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="text-xs text-text-muted">Estimated Cost</div>
                <div className="mt-1.5 text-2xl font-bold font-mono text-primary">
                  {formatUsd(summary.cost)}
                </div>
                <div className="mt-1 text-[11px] font-mono text-text-subtle">
                  Today: {formatUsd(keyInfo.spentToday)}
                </div>
              </div>
            </section>

            {/* Activity Chart */}
            <TimelineChart timeline={data.timeline || []} period={period} />

            {/* Top Models */}
            <section className="rounded-xl border border-border bg-surface overflow-hidden">
              <div className="px-4 py-3.5 sm:px-5 border-b border-border flex items-center justify-between">
                <h3 className="text-sm font-semibold text-text-main">Top Models ({period})</h3>
                <span className="text-xs font-mono text-text-muted">{data.models?.length || 0} models</span>
              </div>
              {(!data.models || data.models.length === 0) ? (
                <div className="p-6 text-center text-xs text-text-muted">No model usage in this period.</div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-surface-2 text-text-muted font-mono uppercase text-[10px]">
                        <tr>
                          <th className="px-5 py-2.5">Model</th>
                          <th className="px-4 py-2.5 text-right">Requests</th>
                          <th className="px-4 py-2.5 text-right">Success</th>
                          <th className="px-4 py-2.5 text-right">Tokens</th>
                          <th className="px-5 py-2.5 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle font-mono">
                        {data.models.map((m) => (
                          <tr key={m.model} className="hover:bg-surface-2/60">
                            <td className="px-5 py-2.5 text-text-main truncate max-w-[360px]">{m.model}</td>
                            <td className="px-4 py-2.5 text-right text-text-main">{formatNumber(m.requests)}</td>
                            <td className={cn("px-4 py-2.5 text-right", m.successRate >= 95 ? "text-success" : m.successRate >= 70 ? "text-warning" : "text-danger")}>
                              {formatPct(m.successRate)}
                            </td>
                            <td className="px-4 py-2.5 text-right text-text-muted">{formatNumber(m.tokens)}</td>
                            <td className="px-5 py-2.5 text-right text-text-main">{formatUsd(m.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {/* Mobile Cards */}
                  <div className="md:hidden divide-y divide-border-subtle">
                    {data.models.map((m) => (
                      <div key={m.model} className="p-4 space-y-1.5 font-mono text-xs">
                        <div className="font-semibold text-text-main break-all">{m.model}</div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-text-muted">
                          <span>Req: <strong className="text-text-main">{formatNumber(m.requests)}</strong></span>
                          <span className={m.successRate >= 95 ? "text-success" : m.successRate >= 70 ? "text-warning" : "text-danger"}>
                            {formatPct(m.successRate)}
                          </span>
                          <span>{formatNumber(m.tokens)} tok</span>
                          <span className="text-text-main">{formatUsd(m.cost)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>

            {/* Recent Requests */}
            <section className="rounded-xl border border-border bg-surface overflow-hidden">
              <div className="px-4 py-3.5 sm:px-5 border-b border-border flex items-center justify-between">
                <h3 className="text-sm font-semibold text-text-main">Recent Requests</h3>
                <span className="text-xs font-mono text-text-muted">Latest {data.recent?.length || 0}</span>
              </div>
              {(!data.recent || data.recent.length === 0) ? (
                <div className="p-6 text-center text-xs text-text-muted">No recent requests recorded for this key.</div>
              ) : (
                <>
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-surface-2 text-text-muted font-mono uppercase text-[10px]">
                        <tr>
                          <th className="px-5 py-2.5">Time</th>
                          <th className="px-4 py-2.5">Status</th>
                          <th className="px-4 py-2.5">Model</th>
                          <th className="px-4 py-2.5 text-right">Tokens</th>
                          <th className="px-5 py-2.5 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle font-mono">
                        {data.recent.map((r, idx) => (
                          <tr key={`${r.timestamp}-${idx}`} className="hover:bg-surface-2/60">
                            <td className="px-5 py-2.5 text-text-muted whitespace-nowrap">{formatTime(r.timestamp)}</td>
                            <td className="px-4 py-2.5">
                              <span
                                className={cn(
                                  "rounded-full border px-2 py-0.5 text-[10px] uppercase",
                                  r.ok
                                    ? "border-success/30 bg-success/10 text-success"
                                    : r.cancelled
                                      ? "border-border bg-surface-2 text-text-muted"
                                      : "border-danger/30 bg-danger/10 text-danger"
                                )}
                              >
                                {r.status}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-text-main truncate max-w-[300px]">{r.model}</td>
                            <td className="px-4 py-2.5 text-right text-text-muted">{formatNumber(r.totalTokens)}</td>
                            <td className="px-5 py-2.5 text-right text-text-main">{formatUsd(r.cost)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="md:hidden divide-y divide-border-subtle">
                    {data.recent.map((r, idx) => (
                      <div key={`${r.timestamp}-${idx}`} className="p-4 space-y-1.5 font-mono text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-text-muted">{formatTime(r.timestamp)}</span>
                          <span
                            className={cn(
                              "rounded-full border px-2 py-0.5 text-[10px] uppercase",
                              r.ok
                                ? "border-success/30 bg-success/10 text-success"
                                : r.cancelled
                                  ? "border-border bg-surface-2 text-text-muted"
                                  : "border-danger/30 bg-danger/10 text-danger"
                            )}
                          >
                            {r.status}
                          </span>
                        </div>
                        <div className="text-text-main break-all">{r.model}</div>
                        <div className="flex items-center justify-between text-[11px] text-text-muted">
                          <span>{formatNumber(r.totalTokens)} tokens</span>
                          <span className="text-text-main">{formatUsd(r.cost)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </section>
          </>
        )}
      </div>
    </PublicShell>
  );
}
