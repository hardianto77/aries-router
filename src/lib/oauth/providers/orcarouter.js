import { ORCAROUTER_CONFIG } from "../constants/oauth.js";

const orcarouter = {
  config: ORCAROUTER_CONFIG,
  flowType: "device_code",
  requestDeviceCode: async (config) => {
    const res = await fetch(config.deviceCodeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        client_id: config.clientId,
        scope: config.scope,
      }),
    });
    if (!res.ok) {
      const error = await res.text().catch(() => "");
      throw new Error(`OrcaRouter device code request failed (${res.status}): ${error}`);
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
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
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
    const tokenValue = data.access_token || data.api_key || data.key || data.token;
    if (tokenValue) {
      data.access_token = tokenValue;
      data.api_key = tokenValue;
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
    const token = tokens.api_key || tokens.access_token;
    if (!token) return {};
    try {
      const res = await fetch(ORCAROUTER_CONFIG.keyInfoUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return {};
      const data = await res.json().catch(() => ({}));
      const info = data.data || data;
      return {
        label: info.label || info.name || undefined,
        displayName: info.label || info.name || "OrcaRouter Account",
      };
    } catch {
      return {};
    }
  },
  mapTokens: (tokens, extra = {}) => ({
    accessToken: tokens.api_key || tokens.access_token,
    apiKey: tokens.api_key || tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    scope: tokens.scope || ORCAROUTER_CONFIG.scope,
    tokenType: tokens.token_type || "Bearer",
    displayName: extra?.displayName || "OrcaRouter Account",
    providerSpecificData: {
      baseUrl: ORCAROUTER_CONFIG.inferenceBaseUrl,
      ...(extra?.label ? { keyLabel: extra.label } : {}),
    },
  }),
};

export default orcarouter;
