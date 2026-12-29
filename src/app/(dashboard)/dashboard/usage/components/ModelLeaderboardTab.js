"use client";

import { useState, useEffect } from "react";
import Card from "@/shared/components/Card";
import { TableScroll } from "@/shared/components/PageShell";
import EmptyWithAction from "./EmptyWithAction.js";

export default function ModelLeaderboardTab({ period }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/usage/leaderboard?period=${period}`)
      .then((r) => r.json())
      .then((json) => {
        if (active) setData(json);
      })
      .catch(() => {
        if (active) setData(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [period]);

  if (loading) return <div className="text-text-muted text-sm">Loading leaderboard...</div>;
  if (!data || !data.leaderboard || data.leaderboard.length === 0) {
    return (
      <EmptyWithAction
        icon="leaderboard"
        title="No model traffic yet"
        hint="The leaderboard ranks models by request volume once your first request lands."
        actionHref="/dashboard/endpoint"
        actionLabel="Get an API key"
        secondaryHref="/dashboard/arena"
        secondaryLabel="Send a test request"
      />
    );
  }

  const fmt = (n) => {
    if (n >= 1e9) return (n / 1e9).toFixed(1) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return String(n);
  };

  return (
    <Card padding="none" className="overflow-hidden min-w-0">
      <div className="px-4 py-3 border-b border-border-subtle bg-surface-2/40 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider">Model Leaderboard</h3>
        <span className="text-xs text-text-muted tabular-nums">{data.leaderboard.length} models</span>
      </div>
      <TableScroll className="mx-0 px-0" minWidth="min-w-[660px]">
        <table className="w-full text-sm">
          <thead className="bg-surface-2/30 text-text-muted uppercase text-xs border-b border-border-subtle">
            <tr>
              <th className="px-3 sm:px-4 py-2.5 text-left font-medium whitespace-nowrap">#</th>
              <th className="px-3 sm:px-4 py-2.5 text-left font-medium whitespace-nowrap">Model</th>
              <th className="px-3 sm:px-4 py-2.5 text-right font-medium whitespace-nowrap">Requests</th>
              <th className="px-3 sm:px-4 py-2.5 text-right font-medium whitespace-nowrap">Success Rate</th>
              <th className="px-3 sm:px-4 py-2.5 text-right font-medium whitespace-nowrap">Prompt Tokens</th>
              <th className="px-3 sm:px-4 py-2.5 text-right font-medium whitespace-nowrap">Completion</th>
              <th className="px-3 sm:px-4 py-2.5 text-right font-medium whitespace-nowrap">Avg/Req</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {data.leaderboard.map((m, i) => (
              <tr key={i} className="hover:bg-bg-hover/50 transition-colors">
                <td className="px-3 sm:px-4 py-2.5 text-text-muted tabular-nums">{i + 1}</td>
                <td className="px-3 sm:px-4 py-2.5 max-w-[260px] truncate font-mono text-xs text-text-main" title={m.model}>
                  {m.model}
                </td>
                <td className="px-3 sm:px-4 py-2.5 text-right text-text-main font-mono tabular-nums">{fmt(m.requests)}</td>
                <td className="px-3 sm:px-4 py-2.5 text-right font-mono tabular-nums">
                  <span className={Number(m.successRate) >= 95 ? "text-emerald-400" : Number(m.successRate) >= 80 ? "text-amber-400" : "text-red-400"}>
                    {m.successRate}%
                  </span>
                </td>
                <td className="px-3 sm:px-4 py-2.5 text-right text-text-muted font-mono tabular-nums">{fmt(m.promptTokens)}</td>
                <td className="px-3 sm:px-4 py-2.5 text-right text-text-muted font-mono tabular-nums">{fmt(m.completionTokens)}</td>
                <td className="px-3 sm:px-4 py-2.5 text-right text-text-muted font-mono tabular-nums">{fmt(m.avgTokensPerRequest)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Card>
  );
}
