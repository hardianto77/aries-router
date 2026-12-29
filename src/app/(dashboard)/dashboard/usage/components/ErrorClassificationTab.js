"use client";

import { useState, useEffect } from "react";
import Card from "@/shared/components/Card";
import { TableScroll } from "@/shared/components/PageShell";
import EmptyWithAction from "./EmptyWithAction.js";

export default function ErrorClassificationTab({ period }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/usage/errors?period=${period}`)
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

  if (loading) return <div className="text-text-muted text-sm">Loading error data...</div>;
  if (!data || data.total === 0) {
    return (
      <EmptyWithAction
        icon="check_circle"
        title="No errors in this period"
        hint="Nothing failed — pick a wider period to inspect past errors."
        actionHref="/dashboard/console-log"
        actionLabel="Open console log"
      />
    );
  }

  const statusEntries = Object.entries(data.byStatus || {}).sort((a, b) => b[1].count - a[1].count);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3">
        <Card padding="sm" className="min-w-0">
          <div className="text-xs text-text-muted uppercase tracking-wider">Total Requests</div>
          <div className="text-2xl font-semibold text-text-main mt-1 tabular-nums">{data.total.toLocaleString()}</div>
        </Card>
        <Card padding="sm" className="min-w-0">
          <div className="text-xs text-text-muted uppercase tracking-wider">Errors</div>
          <div className="text-2xl font-semibold text-red-400 mt-1 tabular-nums">{data.errors.toLocaleString()}</div>
        </Card>
        <Card padding="sm" className="min-w-0">
          <div className="text-xs text-text-muted uppercase tracking-wider">Error Rate</div>
          <div className="text-2xl font-semibold text-amber-400 mt-1 tabular-nums">{data.errorRate}%</div>
        </Card>
      </div>

      <Card padding="sm" className="min-w-0">
        <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider mb-3">Errors by Status</h3>
        <div className="space-y-2.5">
          {statusEntries.map(([status, info]) => {
            const pct = data.total > 0 ? Math.min(100, (info.count / data.total) * 100) : 0;
            return (
              <div key={status} className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-sm font-mono text-text-main min-w-0 truncate" title={status}>
                  {status}
                </span>
                <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
                  <div className="w-20 sm:w-36 h-2 bg-surface-2 rounded-full overflow-hidden border border-border-subtle">
                    <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-sm font-mono text-text-main w-14 sm:w-16 text-right tabular-nums">
                    {info.count.toLocaleString()}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {data.topErrorModels?.length > 0 && (
        <Card padding="none" className="overflow-hidden min-w-0">
          <div className="px-4 py-3 border-b border-border-subtle bg-surface-2/40">
            <h3 className="text-xs font-semibold text-text-muted uppercase tracking-wider">Top Error Models</h3>
          </div>
          <TableScroll className="mx-0 px-0" minWidth="min-w-[460px]">
            <table className="w-full text-sm">
              <thead className="bg-surface-2/30 text-text-muted uppercase text-xs border-b border-border-subtle">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium whitespace-nowrap">Model</th>
                  <th className="px-4 py-2.5 text-right font-medium whitespace-nowrap">Errors</th>
                  <th className="px-4 py-2.5 text-right font-medium whitespace-nowrap">Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {data.topErrorModels.map((m, i) => (
                  <tr key={i} className="hover:bg-bg-hover/50 transition-colors">
                    <td className="px-4 py-2.5 max-w-[260px] truncate font-mono text-xs text-text-main" title={m.model}>
                      {m.model}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-red-400 tabular-nums">
                      {m.errors.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-text-muted tabular-nums">
                      {m.totalTokens.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Card>
      )}
    </div>
  );
}
