import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { ORCAROUTER_CREDITS_URL, ORCAROUTER_KEY_INFO_URL } from "../orcarouter.js";

export async function getOrcarouterUsage(token, proxyOptions = null, options = {}) {
  const bearer = typeof token === "string" ? token.trim() : "";
  if (!bearer) {
    return {
      plan: "OrcaRouter",
      message: "OrcaRouter API key or OAuth token not available.",
    };
  }
  const fetchFn = options.fetch || proxyAwareFetch;
  const headers = {
    Authorization: `Bearer ${bearer}`,
    Accept: "application/json",
  };
  try {
    const [keyRes, creditsRes] = await Promise.all([
      fetchFn(ORCAROUTER_KEY_INFO_URL, { method: "GET", headers }, proxyOptions).catch((e) => ({ ok: false, status: 0, error: e })),
      fetchFn(ORCAROUTER_CREDITS_URL, { method: "GET", headers }, proxyOptions).catch((e) => ({ ok: false, status: 0, error: e })),
    ]);

    if (keyRes.status === 401 || keyRes.status === 403) {
      return { plan: "OrcaRouter", message: "OrcaRouter authentication failed. Check API key or re-authenticate." };
    }
    if (!keyRes.ok && !creditsRes.ok) {
      return { plan: "OrcaRouter", message: `OrcaRouter API error (${keyRes.status || creditsRes.status || 500})` };
    }

    const keyData = keyRes.ok ? (await keyRes.json().catch(() => ({}))) : {};
    const credData = creditsRes.ok ? (await creditsRes.json().catch(() => ({}))) : {};
    const k = keyData.data || keyData;
    const c = credData.data || credData;

    const quotas = {
      "Free Models ($0/request)": {
        used: 0,
        total: 0,
        remainingPercentage: 100,
        unlimited: true,
        resetAt: null,
      },
    };

    const totalCredits = Number(c.total_credits ?? c.credits ?? k.limit ?? NaN);
    const totalUsage = Number(c.total_usage ?? c.usage ?? k.usage ?? 0);
    if (Number.isFinite(totalCredits) && totalCredits >= 0) {
      const remaining = Math.max(0, totalCredits - (Number.isFinite(totalUsage) ? totalUsage : 0));
      quotas["Credits (USD)"] = {
        used: Number.isFinite(totalUsage) ? totalUsage : 0,
        total: totalCredits,
        remainingPercentage: totalCredits > 0 ? Math.max(0, Math.min(100, Math.round((remaining / totalCredits) * 100))) : 100,
        resetAt: null,
        unlimited: false,
        isCreditBalance: true,
        currency: "USD",
      };
    }

    return {
      plan: k.is_free_tier ? "OrcaRouter (Free Tier)" : "OrcaRouter",
      quotas,
    };
  } catch (err) {
    return { plan: "OrcaRouter", message: err?.message || "Failed to fetch OrcaRouter usage" };
  }
}
