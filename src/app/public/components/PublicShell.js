"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import LogoMark from "@/shared/components/LogoMark";
import { cn } from "@/shared/utils/cn";

const NAV_ITEMS = [
  { key: "uptime", href: "/", matchPaths: ["/", "/public/uptime"], icon: "dns", label: "Status" },
  { key: "usage", href: "/public/usage", matchPaths: ["/public/usage"], icon: "bar_chart", label: "API Usage" },
  { key: "claim", href: "/claim", matchPaths: ["/claim"], icon: "vpn_key", label: "Claim Voucher" },
  { key: "landing", href: "/landing", matchPaths: ["/landing"], icon: "rocket_launch", label: "Overview" },
  { key: "docs", href: "/landing#docs", matchPaths: [], icon: "menu_book", label: "Docs" },
  { key: "quickstart", href: "/#quickstart", matchPaths: [], icon: "code", label: "Quick Start" },
];

function isNavItemActive(item, activeTab, pathname) {
  if (item.matchPaths?.length > 0 && pathname) {
    if (item.matchPaths.includes(pathname)) return true;
  }
  return activeTab === item.key;
}

export default function PublicShell({
  activeTab = "uptime",
  subtitle = "public status",
  headerRight = null,
  children,
}) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth >= 1024) setMenuOpen(false);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-screen flex flex-col bg-bg text-text-main overflow-x-clip">
      {/* Desktop Header Menu (lg+) / Mobile Header + Sidebar trigger (<lg) */}
      <header className="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 sm:h-16 w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link href="/" className="inline-flex items-center gap-2.5 min-w-0 shrink-0 group">
            <LogoMark className="size-7 sm:size-8 shrink-0" />
            <div className="flex flex-col leading-tight min-w-0">
              <span className="text-sm font-semibold tracking-tight text-text-main group-hover:text-primary transition-colors truncate">
                Aries Router
              </span>
              <span className="text-[10.5px] font-mono text-text-muted truncate">
                {subtitle}
              </span>
            </div>
          </Link>

          <nav aria-label="Primary navigation" className="hidden lg:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const active = isNavItemActive(item, activeTab, pathname);
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0",
                    active
                      ? "bg-surface-2 text-text-main font-semibold"
                      : "text-text-muted hover:bg-surface-2/60 hover:text-text-main"
                  )}
                >
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {headerRight}
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={menuOpen}
              aria-controls="public-mobile-sidebar"
              className="inline-flex lg:hidden h-9 w-9 sm:w-auto sm:px-3 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 text-text-main hover:bg-surface-3 transition-colors cursor-pointer shrink-0"
            >
              <span className="material-symbols-outlined text-[19px] leading-none">menu</span>
              <span className="hidden sm:inline text-xs font-medium">Menu</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        {children}
      </main>

      {/* Multi-column responsive footer */}
      <footer className="mt-auto border-t border-border bg-bg-alt/70">
        <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-3 sm:col-span-2 lg:col-span-2">
              <Link href="/" className="inline-flex items-center gap-2.5">
                <LogoMark className="size-7 shrink-0" />
                <span className="text-sm font-semibold tracking-tight text-text-main">
                  Aries Router
                </span>
              </Link>
              <p className="max-w-md text-xs leading-relaxed text-text-muted">
                Unified OpenAI &amp; Anthropic-compatible AI gateway with live uptime monitoring, smart combo failover, voucher key claiming, and self-service API usage tracking.
              </p>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-[11px] font-mono uppercase tracking-wider text-text-subtle">
                Portal
              </h3>
              <ul className="space-y-2 text-xs">
                {[
                  { key: "uptime", href: "/", icon: "dns", label: "Status" },
                  { key: "usage", href: "/public/usage", icon: "bar_chart", label: "API Usage" },
                  { key: "claim", href: "/claim", icon: "vpn_key", label: "Claim Voucher" },
                  { key: "landing", href: "/landing", icon: "rocket_launch", label: "Overview" },
                ].map((item) => {
                  const active = activeTab === item.key;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        className={cn(
                          "inline-flex items-center gap-1.5 transition-colors hover:text-primary",
                          active ? "text-primary font-medium" : "text-text-muted"
                        )}
                      >
                        <span className="material-symbols-outlined text-[14px] leading-none opacity-75">
                          {item.icon}
                        </span>
                        <span>{item.label}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-[11px] font-mono uppercase tracking-wider text-text-subtle">
                Developer
              </h3>
              <ul className="space-y-2 text-xs">
                {[
                  { href: "/landing#install", icon: "download", label: "Install Aries Router" },
                  { href: "/landing#docs", icon: "menu_book", label: "Documentation" },
                  { href: "/#endpoints", icon: "api", label: "Endpoints" },
                  { href: "/#monitors", icon: "monitoring", label: "Models & Combos" },
                ].map((item) => (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="inline-flex items-center gap-1.5 text-text-muted transition-colors hover:text-primary"
                    >
                      <span className="material-symbols-outlined text-[14px] leading-none opacity-75">
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="mt-8 flex flex-col items-center justify-between gap-2 border-t border-border/70 pt-4 text-[11px] text-text-subtle sm:flex-row">
            <span>(c) 2026 Aries Router · Endpoint &amp; Key Public Portal</span>
            <span className="font-mono">OpenAI &amp; Anthropic Compatible API</span>
          </div>
        </div>
      </footer>

      {/* Mobile & Tablet Sidebar Drawer (<lg) */}
      {menuOpen && (
        <div id="public-mobile-sidebar" className="fixed inset-0 z-[70] lg:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMenuOpen(false)}
            className="absolute inset-0 bg-black/55"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            className="slide-in-right absolute right-0 top-0 flex h-full w-[min(82vw,290px)] flex-col border-l border-border bg-surface shadow-xl"
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-4">
              <Link href="/" onClick={() => setMenuOpen(false)} className="inline-flex items-center gap-2 min-w-0">
                <LogoMark className="size-6 shrink-0" />
                <span className="text-sm font-semibold text-text-main truncate">Aries Router</span>
              </Link>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Close menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-text-muted hover:bg-surface-2 hover:text-text-main transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px] leading-none">close</span>
              </button>
            </div>

            <nav aria-label="Mobile navigation" className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const active = isNavItemActive(item, activeTab, pathname);
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    onClick={() => setMenuOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-11 items-center gap-3 rounded-lg px-3 text-sm transition-colors",
                      active
                        ? "bg-surface-2 text-text-main font-semibold"
                        : "text-text-muted hover:bg-surface-2/60 hover:text-text-main"
                    )}
                  >
                    <span
                      className={cn(
                        "material-symbols-outlined text-[18px] leading-none shrink-0",
                        active ? "text-primary" : "text-text-subtle"
                      )}
                    >
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </nav>

            <div className="shrink-0 border-t border-border px-4 py-3 text-[11px] text-text-subtle">
              OpenAI &amp; Anthropic Compatible API
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
