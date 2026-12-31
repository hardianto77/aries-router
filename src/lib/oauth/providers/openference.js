import { OPENFERENCE_CONFIG } from "../constants/oauth.js";

const openference = {
  config: OPENFERENCE_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    const res = await fetch(config.deviceCodeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": config.userAgent,
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        scope: config.scope,
      }),
    });
    if (!res.ok) {
      const error = await res.text().catch(() => "");
      throw new Error(`Openference device code request failed (${res.status}): ${error}`);
    }
    const data = await res.json();
    return {
      device_code: data.device_code,
      user_code: data.user_code,
      verification_uri: data.verification_uri,
      verification_uri_complete: data.verification_uri_complete,
      expires_in: data.expires_in,
      interval: data.interval,
    };
  },
  pollToken: async (config, deviceCode) => {
    const res = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": config.userAgent,
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: config.clientId,
      }),
    });
    let data;
    try {
      data = await res.json();
    } catch {
      const text = await res.text().catch(() => "");
      data = { error: "invalid_response", error_description: text };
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
    if (!tokens?.access_token) return {};
    try {
      const res = await fetch(OPENFERENCE_CONFIG.userinfoUrl, {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`,
          Accept: "application/json",
          "User-Agent": OPENFERENCE_CONFIG.userAgent,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return {};
      const data = await res.json().catch(() => ({}));
      const u = data.user || data.data || data;
      return {
        email: u.email || undefined,
        displayName: u.name || u.username || u.email || "Openference User",
        plan: u.plan?.name || u.plan || undefined,
      };
    } catch {
      return {};
    }
  },
  mapTokens: (tokens, extra = {}) => ({
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in || 3600,
    scope: tokens.scope || OPENFERENCE_CONFIG.scope,
    tokenType: tokens.token_type || "Bearer",
    email: extra?.email || undefined,
    name: extra?.email || extra?.displayName || "Openference User",
    displayName: extra?.displayName || extra?.email || "Openference User",
    providerSpecificData: {
      baseUrl: OPENFERENCE_CONFIG.inferenceBaseUrl,
      ...(extra?.plan ? { plan: extra.plan } : {}),
    },
  }),
};

export default openference;
