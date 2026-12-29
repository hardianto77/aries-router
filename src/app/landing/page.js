"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import PublicShell from "@/app/public/components/PublicShell";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { cn } from "@/shared/utils/cn";

const GITHUB_URL = "https://github.com/hardianto77/aries-router";
const INSTALL_CMD =
  "git clone https://github.com/hardianto77/aries-router.git && cd aries-router && npm install && npm run build && npm run start";

const DOC_TABS = [
  { key: "curl", label: "cURL" },
  { key: "python", label: "Python" },
  { key: "node", label: "Node.js" },
  { key: "anthropic", label: "Anthropic" },
];

const ENDPOINTS = [
  { method: "POST", path: "/v1/chat/completions", protocol: "OpenAI", desc: "Chat completions & SSE streaming" },
  { method: "POST", path: "/v1/messages", protocol: "Anthropic", desc: "Anthropic Messages endpoint (Claude Code compatible)" },
  { method: "POST", path: "/v1/responses", protocol: "OpenAI", desc: "Responses API endpoint for agent workflows" },
  { method: "GET", path: "/v1/models", protocol: "REST", desc: "Models and combos scoped by your API key" },
  { method: "GET", path: "/api/public/uptime", protocol: "REST", desc: "Live 24h / 7d / 30d status & uptime metrics" },
];

const CAPABILITIES = [
  {
    icon: "hub",
    title: "Unified API Interface",
    desc: "Access multiple LLM providers behind one OpenAI and Anthropic-compatible endpoint.",
  },
  {
    icon: "sync",
    title: "Multi-Account Failover",
    desc: "Rotate accounts, keys, and outbound proxies automatically when rate limits or upstream errors occur.",
  },
  {
    icon: "tune",
    title: "Smart Combo Routing",
    desc: "Bundle fallback chains under one combo alias without changing client code.",
  },
  {
    icon: "vpn_key",
    title: "Scoped API Keys & Vouchers",
    desc: "Restrict allowed models per API key, monitor token limits, and distribute claimable vouchers.",
  },
  {
    icon: "compress",
    title: "Token Saver & Cache",
    desc: "Optional context pruning and semantic response cache before forwarding requests upstream.",
  },
  {
    icon: "database",
    title: "Self-Hosted SQLite",
    desc: "Single Node.js server backed by SQLite with no external database or cache dependency.",
  },
];

function CopyButton({ text, label = "Copy", copiedKey, id, onCopy }) {
  const isCopied = copiedKey === id;
  return (
    <button
      type="button"
      onClick={() => onCopy(text, id)}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-surface-2 px-2.5 text-xs font-medium text-text-muted transition-colors hover:bg-surface-3 hover:text-text-main cursor-pointer shrink-0"
    >
      <span className="material-symbols-outlined text-[14px] leading-none">
        {isCopied ? "check" : "content_copy"}
      </span>
      <span>{isCopied ? "Copied" : label}</span>
    </button>
  );
}

export default function LandingPage() {
  const [origin, setOrigin] = useState("http://localhost:20128");
  const [activeDocTab, setActiveDocTab] = useState("curl");
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    if (typeof window !== "undefined" && window.location?.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const codeSnippets = useMemo(() => {
    const baseUrl = `${origin}/v1`;
    return {
      curl: `curl ${baseUrl}/chat/completions \\
  -H "Content-Type: application/json" \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -d '{
    "model": "default",
    "messages": [
      { "role": "user", "content": "Hello" }
    ],
    "stream": true
  }'`,
      python: `from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key="YOUR_API_KEY",
)

resp = client.chat.completions.create(
    model="default",
    messages=[{"role": "user", "content": "Hello"}],
)
print(resp.choices[0].message.content)`,
      node: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: "YOUR_API_KEY",
});

const resp = await client.chat.completions.create({
  model: "default",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(resp.choices[0].message.content);`,
      anthropic: `export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"

curl ${origin}/v1/messages \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: YOUR_API_KEY" \\
  -H "anthropic-version: 2023-06-01" \\
  -d '{
    "model": "default",
    "max_tokens": 512,
    "messages": [{ "role": "user", "content": "Hello" }]
  }'`,
    };
  }, [origin]);

  return (
    <PublicShell activeTab="landing" subtitle="overview & docs">
      <div className="space-y-8 font-sans">
        {/* Clean Overview Header matching Status / UptimeView typography */}
        <section className="space-y-5 border-b border-border pb-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2.5">
                <span className="size-2.5 rounded-full bg-primary shrink-0" />
                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-text-main">
                  Aries Router
                </h1>
              </div>
              <p className="max-w-2xl text-xs sm:text-sm leading-relaxed text-text-muted">
                Self-hosted OpenAI &amp; Anthropic-compatible AI gateway with provider pool rotation, smart combo failover, and live API usage monitoring.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link
                href="/"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white transition-colors hover:bg-primary/90"
              >
                <span className="material-symbols-outlined text-[15px] leading-none">monitoring</span>
                <span>Live Status</span>
              </Link>
              <a
                href="#install"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-text-main transition-colors hover:bg-surface-2"
              >
                <span className="material-symbols-outlined text-[15px] leading-none">download</span>
                <span>Install</span>
              </a>
              <a
                href="#docs"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-medium text-text-main transition-colors hover:bg-surface-2"
              >
                <span className="material-symbols-outlined text-[15px] leading-none">menu_book</span>
                <span>Docs</span>
              </a>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-0 overflow-hidden rounded-xl border border-border bg-surface divide-y sm:grid-cols-3 sm:divide-y-0 sm:divide-x divide-border-subtle">
            <div className="p-3.5 sm:p-4">
              <div className="text-xs text-text-muted">API Protocol</div>
              <div className="mt-1 text-sm font-semibold text-text-main">OpenAI &amp; Anthropic</div>
            </div>
            <div className="p-3.5 sm:p-4">
              <div className="text-xs text-text-muted">Routing &amp; Failover</div>
              <div className="mt-1 text-sm font-semibold text-text-main">Multi-Account &amp; Combos</div>
            </div>
            <div className="p-3.5 sm:p-4">
              <div className="text-xs text-text-muted">Deployment</div>
              <div className="mt-1 text-sm font-semibold text-text-main">Node.js + Local SQLite</div>
            </div>
          </div>
        </section>

        {/* Install Aries Router */}
        <section id="install" className="scroll-mt-20 space-y-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-sm font-semibold text-text-main">Install Aries Router</h2>
            <p className="text-xs text-text-muted">
              GitHub:{" "}
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-primary hover:underline"
              >
                hardianto77/aries-router
              </a>
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2/60 px-3.5 py-2 sm:px-4">
              <span className="text-xs font-medium text-text-muted">Shell · Node.js 20+</span>
              <CopyButton text={INSTALL_CMD} copiedKey={copied} id="install-cmd" onCopy={copy} />
            </div>
            <pre className="overflow-x-auto bg-bg-alt p-3.5 sm:p-4 font-mono text-xs leading-relaxed text-text-main whitespace-pre">
              <code>{`git clone https://github.com/hardianto77/aries-router.git\ncd aries-router\nnpm install\nnpm run build\nnpm run start`}</code>
            </pre>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {[
              {
                step: "1. Clone & Start",
                desc: "Clone the repository, install dependencies, run production build, and start the HTTP server.",
              },
              {
                step: "2. Configure Dashboard",
                desc: "Open /dashboard to add provider credentials, create routing combos, and issue API keys.",
              },
              {
                step: "3. Connect Clients",
                desc: "Set your client base URL to http://localhost:20128/v1 and pass your Dashboard API key.",
              },
            ].map((item) => (
              <div key={item.step} className="rounded-xl border border-border bg-surface p-3.5 sm:p-4 space-y-1">
                <h3 className="text-xs sm:text-sm font-semibold text-text-main">{item.step}</h3>
                <p className="text-xs leading-relaxed text-text-muted">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Documentation */}
        <section id="docs" className="scroll-mt-20 space-y-3">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-sm font-semibold text-text-main">Documentation</h2>
            <span className="text-xs text-text-muted">Endpoints, authentication, and client SDK examples</span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-border bg-surface p-3.5 sm:p-4 space-y-2">
              <h3 className="text-xs sm:text-sm font-semibold text-text-main">Authentication Header</h3>
              <p className="text-xs leading-relaxed text-text-muted">
                Authenticate requests using an active Dashboard API key via Bearer token or Anthropic x-api-key header.
              </p>
              <div className="overflow-x-auto rounded-lg border border-border/70 bg-bg-alt px-3 py-2 font-mono text-xs text-text-main">
                Authorization: Bearer YOUR_API_KEY
              </div>
            </div>

            <div className="rounded-xl border border-border bg-surface p-3.5 sm:p-4 space-y-2">
              <h3 className="text-xs sm:text-sm font-semibold text-text-main">Model &amp; Combo Routing</h3>
              <p className="text-xs leading-relaxed text-text-muted">
                Route directly with provider/model notation or specify a configured combo alias for fallback routing.
              </p>
              <div className="overflow-x-auto rounded-lg border border-border/70 bg-bg-alt px-3 py-2 font-mono text-xs text-text-main">
                &quot;model&quot;: &quot;default&quot; | &quot;provider/model-id&quot;
              </div>
            </div>
          </div>

          {/* Endpoints Table */}
          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="border-b border-border bg-surface-2/60 px-3.5 py-2 sm:px-4 text-xs font-semibold text-text-main">
              API Endpoints
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[540px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border/70 text-xs font-medium text-text-subtle">
                    <th className="px-4 py-2.5">Method</th>
                    <th className="px-4 py-2.5">Path</th>
                    <th className="px-4 py-2.5">Protocol</th>
                    <th className="px-4 py-2.5">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {ENDPOINTS.map((ep) => (
                    <tr key={ep.path} className="hover:bg-surface-2/40">
                      <td className="px-4 py-2.5 font-mono font-semibold text-primary whitespace-nowrap">{ep.method}</td>
                      <td className="px-4 py-2.5 font-mono text-text-main whitespace-nowrap">{ep.path}</td>
                      <td className="px-4 py-2.5 text-text-muted whitespace-nowrap">{ep.protocol}</td>
                      <td className="px-4 py-2.5 text-text-muted">{ep.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* SDK Examples */}
          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2/60 px-3 py-2 sm:px-4">
              <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Documentation examples">
                {DOC_TABS.map((tab) => {
                  const active = activeDocTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveDocTab(tab.key)}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer",
                        active
                          ? "bg-surface text-text-main font-semibold border border-border"
                          : "text-text-muted hover:text-text-main"
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
              <CopyButton
                text={codeSnippets[activeDocTab]}
                copiedKey={copied}
                id={`doc-${activeDocTab}`}
                onCopy={copy}
              />
            </div>
            <pre className="overflow-x-auto bg-bg-alt p-3.5 sm:p-4 font-mono text-xs leading-relaxed text-text-main whitespace-pre">
              <code>{codeSnippets[activeDocTab]}</code>
            </pre>
          </div>
        </section>

        {/* Core Capabilities */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-text-main">Core Capabilities</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {CAPABILITIES.map((cap) => (
              <div key={cap.title} className="rounded-xl border border-border bg-surface p-3.5 sm:p-4 space-y-2">
                <div className="inline-flex size-8 items-center justify-center rounded-lg border border-border bg-surface-2 text-primary">
                  <span className="material-symbols-outlined text-[18px] leading-none">{cap.icon}</span>
                </div>
                <h3 className="text-xs sm:text-sm font-semibold text-text-main">{cap.title}</h3>
                <p className="text-xs leading-relaxed text-text-muted">{cap.desc}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </PublicShell>
  );
}
