import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { OPENFERENCE_USERINFO_URL, OPENFERENCE_USER_AGENT } from "../openference.js";

export async function getOpenferenceUsage(token, proxyOptions = null, options = {}) {
  const bearer = typeof token === "string" ? token.trim() : "";
  if (!bearer) {
    return {
      plan: "Openference",
      message: "Openference credential not available.",
    };
  }
  const fetchFn = options.fetch || proxyAwareFetch;
  try {
    const res = await fetchFn(
      OPENFERENCE_USERINFO_URL,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${bearer}`,
          Accept: "application/json",
          "User-Agent": OPENFERENCE_USER_AGENT,
        },
      },
      proxyOptions,
    );
    if (res.status === 401 || res.status === 403) {
      return { plan: "Openference", message: "Openference authentication failed. Re-authenticate connection." };
    }
    if (!res.ok) {
      return { plan: "Openference", message: `Openference API error (${res.status})` };
    }
    const raw = await res.json().catch(() => ({}));
    const user = raw.user || raw.data || raw;
    const planName = user.plan?.name || user.plan || user.tier || "Free";
    const quotas = {
      "Free Models ($0/token)": {
        used: 0,
        total: 0,
        remainingPercentage: 100,
        unlimited: true,
        resetAt: null,
      },
    };
    const balance = Number(user.balanceUsd ?? user.balance ?? user.credits ?? NaN);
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
      plan: `Openference (${planName})`,
      quotas,
    };
  } catch (err) {
    return { plan: "Openference", message: err?.message || "Failed to fetch Openference usage" };
  }
}
