"use client";

import { Input } from "@/shared/components";

/** Reusable endpoint route row for Local / Cloudflare Tunnel / Tailscale */
export default function EndpointRow({ label, url, copyId, copied, onCopy, badge, actions }) {
  const isActiveTunnel = badge === "CF" || badge === "TS";
  return (
    <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
      <div className="flex items-center justify-between gap-2 sm:w-[96px] shrink-0">
        <span
          title={label}
          className={`inline-flex items-center justify-center gap-1.5 text-xs font-mono px-2.5 h-7 sm:h-9 w-[96px] rounded-[var(--r-control)] text-center font-medium border ${
            isActiveTunnel
              ? "bg-primary/10 border-primary/25 text-primary"
              : "bg-surface-2 border-border-subtle text-text-muted"
          }`}
        >
          {label}
        </span>
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2 flex-1 min-w-0">
        <Input
          value={url}
          readOnly
          className="flex-1 min-w-0 font-mono text-xs sm:text-sm"
          inputClassName="truncate"
        />
        <button
          type="button"
          onClick={() => onCopy(url, copyId)}
          className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--r-control)] border border-border-subtle bg-surface-2/60 text-text-muted hover:border-primary/40 hover:text-primary transition-colors shrink-0"
          aria-label={`Copy ${label} URL`}
          title={`Copy ${label} URL`}
        >
          <span className="material-symbols-outlined text-[18px]">{copied === copyId ? "check" : "content_copy"}</span>
        </button>
        {actions}
      </div>
    </div>
  );
}
