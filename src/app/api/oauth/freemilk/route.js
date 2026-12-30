import { NextResponse } from "next/server";
import { createProviderConnection, getProxyPoolById } from "@/models";
import { normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { toProviderConnectionResponse } from "@/lib/providerConnectionResponse";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  verifyFreeMilkConnection,
  fetchFreeMilkHealth,
  parseFreeMilkProfilePayload,
  trimFreeMilkBase,
  FREEMILK_DEFAULT_BASE,
} from "open-sse/services/freemilkAuth.js";

export const dynamic = "force-dynamic";

async function resolveProxyArgs(proxyPoolId) {
  const pid = proxyPoolId && proxyPoolId !== "__none__" ? String(proxyPoolId).trim() : null;
  if (!pid) return { proxyPoolId: null, proxyOptions: null };
  const pool = await getProxyPoolById(pid);
  if (!pool) return { error: "Proxy pool not found" };
  const proxyOptions = await resolveConnectionProxyConfig({ proxyPoolId: pid });
  return { proxyPoolId: pid, proxyOptions };
}

/**
 * POST /api/oauth/freemilk
 * - action: "probe"   -> test bridge key + baseURL and read /health without saving
 * - mode:   "bridge"  -> verify & save a freemilk-bridge key (opencode-freemilk-auth flow)
 * - mode:   "profile" -> parse & import 1 or many FreeMilk direct profiles / credentials.json
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action || (body?.mode === "profile" ? "connect_profile" : "connect_bridge");
    const proxyRes = await resolveProxyArgs(body?.proxyPoolId);
    if (proxyRes.error) {
      return NextResponse.json({ error: proxyRes.error }, { status: 400 });
    }

    if (action === "probe") {
      const baseUrl = trimFreeMilkBase(body?.baseUrl || FREEMILK_DEFAULT_BASE);
      const apiKey = String(body?.apiKey || "").trim();
      if (!apiKey) {
        const health = await fetchFreeMilkHealth(baseUrl, proxyRes.proxyOptions);
        return NextResponse.json({ valid: Boolean(health.ok), baseUrl, health, error: health.ok ? null : health.error });
      }
      const checked = await verifyFreeMilkConnection({
        baseUrl,
        apiKey,
        providerSpecificData: { mode: "bridge", baseUrl },
        proxyOptions: proxyRes.proxyOptions,
      });
      return NextResponse.json(checked);
    }

    if (action === "connect_profile" || body?.mode === "profile") {
      const rawProfile = body?.profileJson ?? body?.credentials ?? body?.profile;
      const bridgeBaseUrl = trimFreeMilkBase(body?.baseUrl || FREEMILK_DEFAULT_BASE);
      const namePrefix = String(body?.namePrefix || body?.name || "FreeMilk").trim() || "FreeMilk";
      const parsedEntries = parseFreeMilkProfilePayload(rawProfile, { bridgeBaseUrl, namePrefix });

      const saved = [];
      for (const entry of parsedEntries) {
        const psd = normalizeProviderSpecificData("freemilk", {}, {
          ...(entry.providerSpecificData || {}),
          ...(proxyRes.proxyPoolId ? { proxyPoolId: proxyRes.proxyPoolId } : {}),
        });
        const conn = await createProviderConnection({
          provider: "freemilk",
          authType: entry.authType || "apikey",
          apiKey: entry.apiKey,
          name: entry.name,
          email: entry.email || null,
          priority: Number(body?.priority) || 1,
          isActive: true,
          testStatus: "active",
          providerSpecificData: psd,
        });
        saved.push(toProviderConnectionResponse(conn));
      }
      return NextResponse.json({
        success: true,
        importedCount: saved.length,
        connections: saved,
        connection: saved[0],
      }, { status: 201 });
    }

    // Bridge Mode (PXIAOHE/opencode-freemilk-auth contract)
    const baseUrl = trimFreeMilkBase(body?.baseUrl || FREEMILK_DEFAULT_BASE);
    const apiKey = String(body?.apiKey || "").trim();
    if (!apiKey) {
      return NextResponse.json({ error: "Bridge key (fmb_... or BRIDGE_API_KEY) is required" }, { status: 400 });
    }

    let check = null;
    if (!body?.skipVerify) {
      check = await verifyFreeMilkConnection({
        baseUrl,
        apiKey,
        providerSpecificData: { mode: "bridge", baseUrl },
        proxyOptions: proxyRes.proxyOptions,
      });
      if (!check.valid) {
        return NextResponse.json({ error: check.error || "FreeMilk bridge verification failed" }, { status: check.status || 400 });
      }
    }

    const name = String(body?.name || "").trim() || `FreeMilk (${apiKey.startsWith("fmb_") ? apiKey.split("_")[1] || "bridge" : "bridge"})`;
    const psd = normalizeProviderSpecificData("freemilk", {}, {
      mode: "bridge",
      baseUrl,
      ...(proxyRes.proxyPoolId ? { proxyPoolId: proxyRes.proxyPoolId } : {}),
      ...(check?.models?.length ? { discoveredModels: check.models } : {}),
    });

    const created = await createProviderConnection({
      provider: "freemilk",
      authType: "apikey",
      apiKey,
      name,
      priority: Number(body?.priority) || 1,
      isActive: true,
      testStatus: check?.valid ? "active" : "unknown",
      providerSpecificData: psd,
    });

    return NextResponse.json({
      success: true,
      connection: toProviderConnectionResponse(created),
      models: check?.models || [],
      health: check?.health || null,
    }, { status: 201 });
  } catch (error) {
    console.error("[FreeMilk Auth] Error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to connect FreeMilk" },
      { status: 400 },
    );
  }
}
