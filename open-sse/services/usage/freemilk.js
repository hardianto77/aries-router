import {
  extractFreeMilkProfile,
  fetchFreeMilkHealth,
  knownFreeMilkAliases,
} from "../freemilkAuth.js";

/**
 * Pool health / quota card for FreeMilk (opencode-freemilk-auth auth.usage hook).
 */
export async function getFreeMilkUsage(connection, proxyOptions = null) {
  const profile = extractFreeMilkProfile(connection);

  if (profile.direct) {
    const aliases = knownFreeMilkAliases(profile);
    return {
      plan: `FreeMilk Direct Profile (${profile.protocol})`,
      message: `Endpoint: ${profile.baseURL} · Models: ${aliases.join(", ")}${profile.refreshCredentials ? " · Refresh hook configured" : ""}`,
      quotas: {},
    };
  }

  const health = await fetchFreeMilkHealth(profile.baseURL, proxyOptions);
  if (!health.ok) {
    return {
      plan: "freemilk-bridge (unreachable)",
      message: health.error || "Cannot reach freemilk-bridge /health",
      quotas: {},
    };
  }

  const plan = health.configured ? "freemilk-bridge" : "freemilk-bridge (not configured)";
  const quotas = {};
  if (health.accounts > 0) {
    quotas["Healthy Accounts"] = {
      used: health.accountsHealthy,
      total: health.accounts,
      remaining: Math.max(0, health.accounts - health.accountsHealthy),
      unlimited: false,
    };
  }

  return {
    plan,
    message: `freemilk-bridge · ${health.summary}`,
    quotas,
  };
}
