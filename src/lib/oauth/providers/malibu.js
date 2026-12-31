import { MALIBU_CONFIG } from "../constants/oauth.js";

const malibu = {
  config: MALIBU_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    const res = await fetch(config.deviceCodeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ client_name: "aries-router" }),
    });
    if (!res.ok) {
      const error = await res.text().catch(() => "");
      throw new Error(`Malibu device code request failed (${res.status}): ${error}`);
    }
    const data = await res.json();
    return {
      device_code: data.device_code,
      user_code: data.user_code,
      verification_uri: data.verification_uri || config.connectUrl,
      verification_uri_complete: data.verification_uri_complete,
      expires_in: data.expires_in,
      interval: data.interval,
    };
  },
  pollToken: async (config, deviceCode) => {
    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ device_code: deviceCode }),
    });
    let data;
    try {
      data = await res.json();
    } catch {
      const text = await res.text().catch(() => "");
      data = { error: "invalid_response", error_description: text };
    }
    const apiKey = data.api_key || data.access_token || data.token;
    if (apiKey) {
      data.access_token = apiKey;
      data.api_key = apiKey;
      return { ok: true, data };
    }
    const pending =
      data?.error === "authorization_pending" ||
      data?.error === "slow_down";
    return {
      ok: res.ok || pending,
      data,
    };
  },
  postExchange: async (tokens) => {
    const key = tokens.api_key || tokens.access_token;
    const pollEmail = tokens.email || tokens.user?.email || undefined;
    if (!key) return { email: pollEmail };
    try {
      const res = await fetch(MALIBU_CONFIG.usageUrl, {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return { email: pollEmail };
      const data = await res.json().catch(() => ({}));
      const email = pollEmail || data.email || data.user?.email || undefined;
      const accountId = data.account_id || undefined;
      const shortAcct = accountId ? accountId.replace(/^acct_/, "").slice(0, 8) : "";
      const label = email || data.name || data.user?.name || (shortAcct ? `Malibu (${shortAcct})` : "Malibu Account");
      return {
        email,
        accountId,
        name: label,
        displayName: label,
        tier: data.billing_class || data.tier || data.plan || undefined,
      };
    } catch {
      return { email: pollEmail };
    }
  },
  mapTokens: (tokens, extra = {}) => ({
    accessToken: tokens.api_key || tokens.access_token,
    apiKey: tokens.api_key || tokens.access_token,
    tokenType: "Bearer",
    email: extra?.email || undefined,
    name: extra?.email || extra?.name || extra?.displayName || "Malibu Account",
    displayName: extra?.displayName || extra?.email || "Malibu Account",
    providerSpecificData: {
      baseUrl: MALIBU_CONFIG.baseUrl,
      ...(extra?.accountId ? { accountId: extra.accountId } : {}),
      ...(extra?.tier ? { tier: extra.tier } : {}),
    },
  }),
};

export default malibu;
