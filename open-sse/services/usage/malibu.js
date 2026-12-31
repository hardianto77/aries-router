import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { MALIBU_USAGE_URL } from "../malibu.js";

export async function getMalibuUsage(token, proxyOptions = null, options = {}) {
  const bearer = typeof token === "string" ? token.trim() : "";
  if (!bearer) {
    return {
      plan: "Malibu AI",
      message: "Malibu API key or OAuth token not available.",
    };
  }
  const fetchFn = options.fetch || proxyAwareFetch;
  try {
    const res = await fetchFn(
      MALIBU_USAGE_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/json",
        },
      },
      proxyOptions,
    );
    if (res.status === 401 || res.status === 403) {
      return { plan: "Malibu AI", message: "Malibu authentication failed. Re-authenticate or check API key." };
    }
    if (!res.ok) {
      return { plan: "Malibu AI", message: `Malibu usage API error (${res.status})` };
    }
    const data = await res.json().catch(() => ({}));
    const quota = data.quota || data;
    const limit = Number(quota.daily_tokens_limit ?? quota.limit ?? 0);
    const remaining = Number(quota.daily_tokens_remaining ?? quota.remaining ?? 0);
    const used = limit > 0 ? Math.max(0, limit - remaining) : Number(quota.daily_tokens_used ?? 0);
    const resetAt = quota.resets_at || quota.resetAt || null;
    const quotas = {};
    if (limit > 0) {
      quotas["Daily Free Tokens"] = {
        used,
        total: limit,
        remainingPercentage: Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))),
        resetAt,
        unlimited: false,
      };
    } else {
      quotas["Free Models"] = {
        used: 0,
        total: 0,
        remainingPercentage: 100,
        unlimited: true,
        resetAt,
      };
    }
    const balance = Number(data.balance_usd ?? data.credits_usd ?? data.balance ?? NaN);
    if (Number.isFinite(balance)) {
      quotas["Balance (USD)"] = {
        used: 0,
        total: balance,
        remainingPercentage: 100,
        resetAt: null,
        unlimited: false,
        isCreditBalance: true,
        currency: "USD",
      };
    }
    return {
      plan: data.plan ? `Malibu AI (${data.plan})` : "Malibu AI (Free Daily Quota)",
      quotas,
    };
  } catch (err) {
    return { plan: "Malibu AI", message: err?.message || "Failed to fetch Malibu usage" };
  }
}
