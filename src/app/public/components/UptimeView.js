"use client";

import { useState, useEffect, useCallback, useMemo, memo } from "react";
import Link from "next/link";
import PublicShell from "./PublicShell";
import { cn } from "@/shared/utils/cn";

const WINDOWS = [
  { key: "24h", label: "24h" },
  { key: "7d", label: "7d" },
  { key: "30d", label: "30d" },
];

const INITIAL_VISIBLE = 15;

const STATUS_META = {
  operational: {
    label: "Operational",
    dot: "bg-success",
    text: "text-success",
    headline: "All systems operational",
  },
  degraded: {
    label: "Degraded",
    dot: "bg-warning",
    text: "text-warning",
    headline: "Partial degradation",
  },
  down: {
    label: "Down",
    dot: "bg-danger",
    text: "text-danger",
    headline: "Service disruption",
  },
  unknown: {
    label: "Idle",
    dot: "bg-text-subtle",
    text: "text-text-muted",
    headline: "Monitoring active",
  },
};

const QUICKSTART_TABS = [
  { key: "curl", label: "cURL" },
  { key: "python", label: "Python" },
  { key: "node", label: "Node.js" },
  { key: "anthropic", label: "Anthropic" },
];

function formatNumber(n) {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatPct(val) {
  if (typeof val !== "number" || Number.isNaN(val)) return "—";
  return `${val.toFixed(val % 1 === 0 ? 0 : 1)}%`;
}

function formatRelativeTime(iso) {
  if (!iso) return "No traffic";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function formatBucketKey(key, windowKey) {
  if (!key) return "";
  if (windowKey !== "24h") return key;
  try {
    const d = new Date(`${key}:00:00Z`);
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return key;
  }
}

function barColorClass(up, down) {
  const total = up + down;
  if (total <= 0) return "bg-surface-3 opacity-50";
  const rate = (up / total) * 100;
  if (rate >= 95) return "bg-success opacity-85";
  if (rate >= 65) return "bg-warning opacity-90";
  return "bg-danger opacity-95";
}

function CopyButton({ value, label = "Copy" }) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  return (
    <button
      type="button"
      onClick={onCopy}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-[11px] font-medium transition-colors cursor-pointer",
        copied
          ? "border-success/40 text-success"
          : "border-border bg-surface text-text-muted hover:text-text-main"
      )}
      aria-label={copied ? "Copied" : label}
    >
      <span className="material-symbols-outlined text-[14px] leading-none">
        {copied ? "check" : "content_copy"}
      </span>
      <span className="hidden sm:inline">{copied ? "Copied" : label}</span>
    </button>
  );
}

const MonitorBars = memo(function MonitorBars({ bars, buckets, windowKey }) {
  const [activeIdx, setActiveIdx] = useState(null);
  const count = buckets?.length || (windowKey === "7d" ? 7 : windowKey === "30d" ? 30 : 24);
  const hasBars = Array.isArray(bars) && bars.length > 0;
  const activeTuple = hasBars && activeIdx !== null ? (Array.isArray(bars[activeIdx]) ? bars[activeIdx] : [0, 0]) : null;
  const activeUp = activeTuple ? activeTuple[0] : 0;
  const activeDown = activeTuple ? activeTuple[1] : 0;
  const activeTotal = activeUp + activeDown;
  const activeRate = activeTotal > 0 ? ((activeUp / activeTotal) * 100).toFixed(1) : null;

  const pickIdx = (e) => {
    const el = e.target?.closest?.("[data-i]");
    if (!el) return;
    const i = Number(el.dataset.i);
    if (!Number.isNaN(i)) setActiveIdx(i);
  };

  return (
    <div className="mt-2.5">
      <div
        className="flex items-end gap-[2px] h-5 w-full select-none"
        onMouseMove={hasBars ? pickIdx : undefined}
        onClick={hasBars ? pickIdx : undefined}
        onMouseLeave={hasBars ? () => setActiveIdx(null) : undefined}
        role="img"
        aria-label={`Uptime timeline for ${windowKey}`}
      >
        {hasBars
          ? bars.map((t, idx) => (
              <div
                key={idx}
                data-i={idx}
                className={cn(
                  "flex-1 min-w-[2px] h-full rounded-[2px] cursor-pointer",
                  barColorClass(Array.isArray(t) ? t[0] : 0, Array.isArray(t) ? t[1] : 0),
                  activeIdx === idx && "opacity-100 ring-1 ring-primary"
                )}
              />
            ))
          : Array.from({ length: count }).map((_, idx) => (
              <div key={idx} className="flex-1 min-w-[2px] h-full rounded-[2px] bg-surface-3 opacity-35" />
            ))}
      </div>

      <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-mono text-text-subtle min-h-[14px]">
        {activeTuple ? (
          <span className="text-text-main truncate">
            {formatBucketKey(buckets?.[activeIdx], windowKey)} ·{" "}
            {activeTotal > 0 ? (
              <>
                <span className="text-success">{activeUp} ok</span>
                {" / "}
                <span className={activeDown > 0 ? "text-danger" : "text-text-muted"}>{activeDown} err</span>
                {" "}({activeRate}%)
              </>
            ) : (
              <span className="text-text-muted">No traffic</span>
            )}
          </span>
        ) : (
          <>
            <span>{windowKey === "24h" ? "24h ago" : windowKey === "7d" ? "7d ago" : "30d ago"}</span>
            <span>Now</span>
          </>
        )}
      </div>
    </div>
  );
});

const MonitorRow = memo(function MonitorRow({ item, buckets, windowKey }) {
  const meta = STATUS_META[item.status] || STATUS_META.unknown;
  return (
    <article className="px-4 py-3.5 sm:px-5 min-w-0">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className={cn("size-2 rounded-full shrink-0", meta.dot)} />
          <h3 className="font-mono text-xs sm:text-[13px] font-medium text-text-main break-all sm:break-normal sm:truncate">
            {item.name}
          </h3>
          {item.type === "combo" && item.memberCount > 0 && (
            <span className="text-[11px] font-mono text-text-subtle shrink-0">
              ({item.memberCount})
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 shrink-0 font-mono text-xs">
          <span className="text-text-main font-semibold">{formatPct(item.uptime)}</span>
          <span className={cn("text-[11px] font-medium", meta.text)}>{meta.label}</span>
        </div>
      </div>

      <MonitorBars bars={item.bars} buckets={buckets} windowKey={windowKey} />

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono text-text-subtle">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span>24h {formatPct(item.uptime24h)}</span>
          <span>7d {formatPct(item.uptime7d)}</span>
          <span>30d {formatPct(item.uptime30d)}</span>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span>{formatNumber(item.requests)} req</span>
          {item.errors > 0 && <span className="text-danger">{formatNumber(item.errors)} err</span>}
          <span>{formatRelativeTime(item.lastRequest)}</span>
        </div>
      </div>
    </article>
  );
});

export default function UptimeView() {
  const [windowKey, setWindowKey] = useState("24h");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [scope, setScope] = useState("models");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [origin, setOrigin] = useState("");
  const [codeTab, setCodeTab] = useState("curl");

  useEffect(() => {
    if (typeof window !== "undefined") setOrigin(window.location.origin);
  }, []);

  const loadUptime = useCallback(async (targetWindow, silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await fetch(`/api/public/uptime?window=${encodeURIComponent(targetWindow)}`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
      setError("");
    } catch (err) {
      setError(err?.message || "Failed to load status data");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadUptime(windowKey, false);
  }, [windowKey, loadUptime]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => loadUptime(windowKey, true), 30000);
    return () => clearInterval(id);
  }, [autoRefresh, windowKey, loadUptime]);

  const rawItems = useMemo(() => {
    if (!data) return [];
    const combos = Array.isArray(data.combos) ? data.combos : [];
    const models = Array.isArray(data.models) ? data.models : [];
    if (scope === "combos") return combos;
    if (scope === "models") return models.length > 0 ? models : combos;
    return [...models, ...combos];
  }, [data, scope]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rawItems.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      if (q && !String(item.name || "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rawItems, statusFilter, search]);

  const visibleItems = showAll ? filteredItems : filteredItems.slice(0, INITIAL_VISIBLE);
  const remaining = filteredItems.length - visibleItems.length;

  const overallMeta = STATUS_META[data?.status || "unknown"] || STATUS_META.unknown;
  const activeSummary = data?.summary || {
    operational: 0,
    degraded: 0,
    down: 0,
    unknown: 0,
    totalRequests: 0,
    totalErrors: 0,
    successRate: null,
  };

  const openaiUrl = origin ? `${origin}/v1` : "https://your-host/v1";
  const anthropicUrl = origin || "https://your-host";

  const sampleModel = useMemo(() => {
    const models = Array.isArray(data?.models) ? data.models : [];
    const healthy = models.find((m) => m.status === "operational");
    const active = models.find((m) => m.requests > 0);
    return healthy?.name || active?.name || models[0]?.name || "gpt-4o";
  }, [data]);

  const snippets = useMemo(() => ({
    curl: `curl ${openaiUrl}/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -d '{
    "model": "${sampleModel}",
    "messages": [{"role": "user", "content": "Hello"}]
  }'`,
    python: `from openai import OpenAI

client = OpenAI(base_url="${openaiUrl}", api_key="YOUR_API_KEY")
resp = client.chat.completions.create(
    model="${sampleModel}",
    messages=[{"role": "user", "content": "Hello"}],
)
print(resp.choices[0].message.content)`,
    node: `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${openaiUrl}", apiKey: "YOUR_API_KEY" });
const resp = await client.chat.completions.create({
  model: "${sampleModel}",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(resp.choices[0].message.content);`,
    anthropic: `import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({ baseURL: "${anthropicUrl}", apiKey: "YOUR_API_KEY" });
const msg = await client.messages.create({
  model: "${sampleModel}",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello" }],
});
console.log(msg.content);`,
  }), [openaiUrl, anthropicUrl, sampleModel]);

  const hasActiveFilters = statusFilter !== "all" || search.trim() !== "";

  const refreshBtn = (
    <button
      type="button"
      onClick={() => loadUptime(windowKey, true)}
      disabled={refreshing}
      aria-label="Refresh status"
      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 sm:px-3 text-xs font-medium text-text-muted hover:text-text-main transition-colors cursor-pointer shrink-0 disabled:opacity-60"
    >
      <span className={cn("material-symbols-outlined text-[16px] leading-none", refreshing && "animate-spin")}>
        refresh
      </span>
      <span className="hidden sm:inline">Refresh</span>
    </button>
  );

  return (
    <PublicShell activeTab="uptime" subtitle="status" headerRight={refreshBtn}>
      <div className="space-y-6">
        {/* Clean status header */}
        <section className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2.5">
              <span className={cn("size-2.5 rounded-full shrink-0", overallMeta.dot)} />
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-text-main">
                {loading && !data ? "Checking status..." : overallMeta.headline}
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-text-muted">
              OpenAI &amp; Anthropic-compatible gateway status, endpoints, and usage.
              {data?.generatedAt ? ` Updated ${formatRelativeTime(data.generatedAt)}.` : ""}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5">
              {WINDOWS.map((w) => (
                <button
                  key={w.key}
                  type="button"
                  onClick={() => { setWindowKey(w.key); setShowAll(false); }}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-mono transition-colors cursor-pointer",
                    windowKey === w.key
                      ? "bg-surface text-text-main font-semibold shadow-sm"
                      : "text-text-muted hover:text-text-main"
                  )}
                >
                  {w.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-mono text-text-muted hover:text-text-main transition-colors cursor-pointer"
            >
              <span className={cn("size-1.5 rounded-full", autoRefresh ? "bg-success" : "bg-text-subtle")} />
              <span>{autoRefresh ? "Auto" : "Paused"}</span>
            </button>
          </div>
        </section>

        {error && (
          <div className="rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
            Failed to load status: {error}
          </div>
        )}

        {/* Compact numeric summary strip */}
        <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 overflow-hidden rounded-xl border border-border bg-surface divide-y sm:divide-y-0 sm:divide-x divide-border-subtle">
          <div className="p-3.5 sm:p-4">
            <div className="text-[11px] text-text-muted">Operational</div>
            <div className="mt-1 text-xl font-semibold font-mono text-success">
              {loading && !data ? "—" : activeSummary.operational}
            </div>
          </div>
          <div className="p-3.5 sm:p-4 border-l border-border-subtle sm:border-l-0">
            <div className="text-[11px] text-text-muted">Degraded</div>
            <div className="mt-1 text-xl font-semibold font-mono text-warning">
              {loading && !data ? "—" : activeSummary.degraded}
            </div>
          </div>
          <div className="p-3.5 sm:p-4">
            <div className="text-[11px] text-text-muted">Down</div>
            <div className="mt-1 text-xl font-semibold font-mono text-danger">
              {loading && !data ? "—" : activeSummary.down}
            </div>
          </div>
          <div className="p-3.5 sm:p-4 border-l border-border-subtle sm:border-l-0">
            <div className="text-[11px] text-text-muted">Success ({windowKey})</div>
            <div className="mt-1 text-xl font-semibold font-mono text-text-main">
              {loading && !data ? "—" : formatPct(activeSummary.successRate)}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1 p-3.5 sm:p-4">
            <div className="text-[11px] text-text-muted">Requests ({windowKey})</div>
            <div className="mt-1 text-xl font-semibold font-mono text-text-main">
              {loading && !data ? "—" : formatNumber(activeSummary.totalRequests)}
            </div>
          </div>
        </section>

        {/* API Endpoints */}
        <section id="endpoints" className="scroll-mt-20 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-sm font-semibold text-text-main">Endpoints</h2>
            <div className="flex items-center gap-4 text-xs">
              <Link href="/claim" className="text-primary hover:underline font-medium">
                Claim Voucher
              </Link>
              <Link href="/public/usage" className="text-text-muted hover:text-text-main">
                Check API Usage
              </Link>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3.5 py-3 min-w-0">
              <div className="min-w-0">
                <div className="text-[10.5px] font-mono text-text-subtle">OpenAI Base URL</div>
                <div className="mt-0.5 text-xs font-mono text-text-main truncate">{openaiUrl}</div>
              </div>
              <CopyButton value={openaiUrl} />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3.5 py-3 min-w-0">
              <div className="min-w-0">
                <div className="text-[10.5px] font-mono text-text-subtle">Anthropic Base URL</div>
                <div className="mt-0.5 text-xs font-mono text-text-main truncate">{anthropicUrl}</div>
              </div>
              <CopyButton value={anthropicUrl} />
            </div>
          </div>
        </section>

        {/* Quick Start */}
        <section id="quickstart" className="scroll-mt-20 rounded-xl border border-border bg-surface p-4 sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-sm font-semibold text-text-main">Quick Start</h2>
            <div className="flex items-center gap-2 overflow-x-auto">
              <div className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5 shrink-0">
                {QUICKSTART_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setCodeTab(t.key)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
                      codeTab === t.key
                        ? "bg-surface text-text-main shadow-sm"
                        : "text-text-muted hover:text-text-main"
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <CopyButton value={snippets[codeTab]} />
            </div>
          </div>
          <div className="mt-3 overflow-x-auto rounded-lg border border-border-subtle bg-bg-alt p-3.5">
            <pre className="text-xs leading-relaxed font-mono text-text-main whitespace-pre">
              <code>{snippets[codeTab]}</code>
            </pre>
          </div>
        </section>

        {/* Monitors */}
        <section id="monitors" className="scroll-mt-20 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-text-main">Models &amp; Combos</h2>
            <span className="text-xs font-mono text-text-subtle">
              {visibleItems.length} / {filteredItems.length}
            </span>
          </div>

          <div className="flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center min-w-0">
              <div className="inline-flex self-start rounded-lg border border-border bg-surface-2 p-0.5">
                {[
                  { key: "models", label: `Models (${data?.models?.length ?? 0})` },
                  { key: "combos", label: `Combos (${data?.combos?.length ?? 0})` },
                  { key: "all", label: "All" },
                ].map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => { setScope(t.key); setShowAll(false); }}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
                      scope === t.key ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {["all", "operational", "degraded", "down", "unknown"].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => { setStatusFilter(st); setShowAll(false); }}
                    className={cn(
                      "rounded-md px-2 py-1 text-[11px] font-medium capitalize transition-colors cursor-pointer",
                      statusFilter === st
                        ? "bg-surface-2 text-text-main font-semibold"
                        : "text-text-muted hover:text-text-main"
                    )}
                  >
                    {st === "unknown" ? "Idle" : st}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative w-full md:w-60 shrink-0">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[15px] text-text-muted">
                search
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setShowAll(false); }}
                placeholder="Filter model or combo..."
                className="h-9 w-full rounded-lg border border-border bg-surface pl-8 pr-8 text-xs text-text-main placeholder:text-text-muted focus:border-primary focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => { setSearch(""); setShowAll(false); }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-subtle hover:text-text-main cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px] leading-none">close</span>
                </button>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-surface divide-y divide-border-subtle">
            {loading && !data ? (
              [0, 1, 2].map((i) => (
                <div key={i} className="h-24 p-4 animate-pulse bg-surface-2/30" />
              ))
            ) : visibleItems.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-xs text-text-muted">No monitors match this filter.</p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={() => { setStatusFilter("all"); setSearch(""); setShowAll(false); }}
                    className="inline-flex h-8 items-center rounded-md border border-border bg-surface-2 px-3 text-xs text-text-main hover:bg-surface-3 cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              visibleItems.map((item) => (
                <MonitorRow
                  key={`${item.type}-${item.name}`}
                  item={item}
                  buckets={data?.buckets}
                  windowKey={windowKey}
                />
              ))
            )}
          </div>

          {remaining > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="w-full rounded-lg border border-border bg-surface py-2 text-xs font-medium text-text-muted hover:text-text-main transition-colors cursor-pointer"
            >
              Show all ({filteredItems.length}) — {remaining} more
            </button>
          )}
        </section>

        <p className="text-center text-[11px] text-text-subtle pb-1">
          Status reflects live request outcomes (recent activity). Client-cancelled requests (HTTP 499) are excluded.
        </p>
      </div>
    </PublicShell>
  );
}
