import { NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { syncAllProvidersWithLiveWarp } from "@/lib/network/providerProxySync.js";

export const dynamic = "force-dynamic";

const run = promisify(execFile);

/**
 * POST /api/proxy-pools/warp-rotate
 * Refreshes Cloudflare WARP tunnel egress, verifies live connectivity via socks5://127.0.0.1:40000,
 * updates the pinned WARP proxy pool record, and binds live WARP across all external providers
 * (or a single target provider when specified).
 */
export async function POST(request) {
  let scriptError = null;
  let scriptOutput = "";
  let body = {};
  try {
    body = await request.json();
  } catch {}

  const targetProvider = body.provider ? String(body.provider).trim() : null;
  const bindToProviders = body.bindToProviders !== false;

  try {
    const { stdout } = await run("bash", ["/home/ubuntu/warp_rotate.sh"], { timeout: 60000 });
    scriptOutput = String(stdout || "");
  } catch (e) {
    scriptError = String(e?.message || e).slice(0, 300);
  }

  let logLine = "";
  try {
    const log = await readFile("/home/ubuntu/warp_rotate.log", "utf8");
    logLine = log.trim().split("\n").pop() || "";
  } catch {}

  if (!bindToProviders) {
    const ip = (scriptOutput.match(/egress=([0-9.]+)/) || logLine.match(/egress:\s*([0-9.]+)/) || [])[1] || null;
    if (!ip || scriptError) {
      return NextResponse.json(
        { success: false, error: scriptError || "Cloudflare WARP verification failed. Check warp-svc status." },
        { status: 502 }
      );
    }
    return NextResponse.json({
      success: true,
      ip,
      lastLine: logLine,
      message: `Verified fresh live WARP egress (${ip}).`,
    });
  }

  if (scriptError) {
    return NextResponse.json(
      {
        success: false,
        ip: null,
        lastLine: logLine,
        error: `Cloudflare WARP failed clean anti-flag verification (${scriptError}). Refusing to bind dead or flagged WARP.`,
      },
      { status: 502 }
    );
  }

  try {
    const result = await syncAllProvidersWithLiveWarp({ targetProvider, timeoutMs: 5000 });
    if (!result.ok || !result.warpLive) {
      const isLocalReject = Boolean(result.error && result.error.includes("local provider"));
      return NextResponse.json(
        {
          success: false,
          ip: null,
          lastLine: logLine,
          error: result.error || scriptError || "Cloudflare WARP is offline or failed live egress verification.",
        },
        { status: isLocalReject ? 400 : 502 }
      );
    }

    const ipLabel = `${result.warpEgressIp || "127.0.0.1"}${result.warpLoc ? ` (${result.warpLoc})` : ""}`;
    const latLabel = result.warpLatencyMs ? `, ${result.warpLatencyMs}ms` : "";
    const message = targetProvider
      ? `Verified fresh live WARP ${ipLabel}${latLabel} and bound ${result.updatedConnections} ${targetProvider} connection(s).`
      : `Verified fresh live WARP ${ipLabel}${latLabel} and bound ${result.providersCovered} providers (${result.updatedConnections} connections, ${result.providerStrategiesUpdated} provider strategies).`;

    return NextResponse.json({
      success: true,
      ip: result.warpEgressIp,
      loc: result.warpLoc,
      latencyMs: result.warpLatencyMs,
      warpPoolId: result.warpPoolId,
      lastLine: logLine,
      providersCovered: result.providersCovered,
      connectionProvidersCovered: result.connectionProvidersCovered,
      providerStrategiesUpdated: result.providerStrategiesUpdated,
      updatedConnections: result.updatedConnections,
      skippedLocalConnections: result.skippedLocalConnections,
      distributed: result,
      message,
    });
  } catch (e) {
    return NextResponse.json(
      { success: false, error: String(e?.message || e || scriptError || "WARP verification & binding failed").slice(0, 500) },
      { status: 500 }
    );
  }
}
