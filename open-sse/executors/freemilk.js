import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { FORMATS } from "../translator/formats.js";
import { translateRequest } from "../translator/index.js";
import {
  extractFreeMilkProfile,
  joinFreeMilkUpstreamUrl,
  resolveFreeMilkModel,
  buildFreeMilkUpstreamHeaders,
  refreshFreeMilkDirectProfile,
  trimFreeMilkBase,
  FREEMILK_USER_AGENT,
} from "../services/freemilkAuth.js";

/**
 * FreeMilk (Milq) executor — ports PXIAOHE/opencode-freemilk-auth + keicodex/freemilk-bridge.
 */
export class FreeMilkExecutor extends BaseExecutor {
  constructor() {
    super("freemilk", PROVIDERS.freemilk || {
      baseUrl: "http://127.0.0.1:18611/v1/chat/completions",
      format: "openai",
      headers: { "User-Agent": FREEMILK_USER_AGENT },
    });
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    const profile = extractFreeMilkProfile(credentials);
    if (profile.direct) {
      return joinFreeMilkUpstreamUrl(profile.baseURL, profile.protocol);
    }
    return `${trimFreeMilkBase(profile.baseURL)}/chat/completions`;
  }

  buildHeaders(credentials) {
    const profile = extractFreeMilkProfile(credentials);
    return buildFreeMilkUpstreamHeaders(profile);
  }

  transformRequest(model, body, stream, credentials) {
    const profile = extractFreeMilkProfile(credentials);
    const upstreamModel = resolveFreeMilkModel(profile, body?.model || model);
    const baseBody = (body && typeof body === "object")
      ? { ...body, model: upstreamModel, stream: Boolean(stream) }
      : { model: upstreamModel, stream: Boolean(stream) };

    if (!profile.direct || profile.protocol === "openai") {
      return baseBody;
    }

    if (profile.protocol === "anthropic") {
      if (!Number.isFinite(Number(baseBody.max_tokens)) || Number(baseBody.max_tokens) <= 0) {
        baseBody.max_tokens = profile.maxApiTokens || 4096;
      }
      const translated = translateRequest(
        FORMATS.OPENAI,
        FORMATS.CLAUDE,
        upstreamModel,
        baseBody,
        Boolean(stream),
        credentials,
        "freemilk",
      );
      if (translated && typeof translated === "object") {
        translated.model = upstreamModel;
        if (!Number.isFinite(Number(translated.max_tokens)) || Number(translated.max_tokens) <= 0) {
          translated.max_tokens = profile.maxApiTokens || 4096;
        }
      }
      return translated;
    }

    if (profile.protocol === "responses") {
      const translated = translateRequest(
        FORMATS.OPENAI,
        FORMATS.OPENAI_RESPONSES,
        upstreamModel,
        baseBody,
        Boolean(stream),
        credentials,
        "freemilk",
      );
      if (translated && typeof translated === "object") {
        translated.model = upstreamModel;
      }
      return translated;
    }

    return baseBody;
  }

  async refreshCredentials(credentials, log) {
    const refreshed = await refreshFreeMilkDirectProfile({ credentials });
    if (refreshed) {
      log?.info?.("FREEMILK", `Refreshed direct profile credentials for ${credentials?.connectionName || "account"}`);
    }
    return refreshed;
  }

  async execute(params) {
    const profile = extractFreeMilkProfile(params?.credentials);
    const responseFormat = profile.direct
      ? (profile.protocol === "anthropic" ? FORMATS.CLAUDE : profile.protocol === "responses" ? FORMATS.OPENAI_RESPONSES : FORMATS.OPENAI)
      : FORMATS.OPENAI;

    const result = await super.execute(params);

    if (profile.direct && profile.refreshCredentials && result?.response?.status === 401) {
      const refreshed = await this.refreshCredentials(params.credentials, params.log);
      if (refreshed) {
        try { await result.response.body?.cancel?.(); } catch {}
        const nextCreds = {
          ...params.credentials,
          apiKey: refreshed.apiKey,
          accessToken: refreshed.accessToken,
          providerSpecificData: refreshed.providerSpecificData,
        };
        const retryResult = await super.execute({ ...params, credentials: nextCreds });
        retryResult.refreshedCredentials = refreshed;
        retryResult.responseFormat = responseFormat;
        return retryResult;
      }
    }

    return { ...result, responseFormat };
  }
}

export default FreeMilkExecutor;
