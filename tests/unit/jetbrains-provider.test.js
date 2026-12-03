import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./helpers/alias-hook.mjs", import.meta.url);

const { PROVIDERS, PROVIDER_MODELS, PROVIDER_OAUTH } = await import("../../open-sse/providers/index.js");
const { PROVIDER_ID_TO_ALIAS, OAUTH_ALIASES, getModelsByProviderId } = await import("../../open-sse/config/providerModels.js");
const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
const { getExecutor, JetBrainsExecutor } = await import("../../open-sse/executors/index.js");
const { hasValuableContent } = await import("../../open-sse/utils/streamHelpers.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const {
  resolveKeepAliveTimeouts,
  DEFAULT_KEEPALIVE_TIMEOUT_MS,
  GOOGLE_KEEPALIVE_TIMEOUT_MS,
  JETBRAINS_KEEPALIVE_TIMEOUT_MS,
} = await import("../../open-sse/config/runtimeConfig.js");
const { default: jetbrainsOAuth } = await import("../../src/lib/oauth/providers/jetbrains.js");

function makeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.sig`;
}

describe("JetBrains AI (Grazie) provider integration", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("registers provider, aliases, oauth config, models, and 1.05M capabilities", () => {
    assert.ok(PROVIDERS.jetbrains);
    assert.equal(PROVIDERS.jetbrains.baseUrl, "https://api.jetbrains.ai/user/v5/llm/openai/v1/chat/completions");
    assert.equal(PROVIDER_ID_TO_ALIAS.jetbrains, "jb");
    assert.equal(OAUTH_ALIASES.jetbrains, "jb");
    assert.equal(PROVIDER_OAUTH.jetbrains.clientId, "junie-cli");
    assert.equal(PROVIDER_OAUTH.jetbrains.fixedPort, 62345);

    const models = getModelsByProviderId("jetbrains");
    assert.equal(models.length, 1);
    assert.equal(models[0].id, "gpt-6-luna");
    assert.equal(models[0].contextLength, 1050000);
    assert.equal(PROVIDER_MODELS.jb[0].id, "gpt-6-luna");

    const caps = getCapabilitiesForModel("jetbrains", "gpt-6-luna");
    assert.equal(caps.contextWindow, 1050000);
    assert.equal(caps.maxOutput, 128000);
    assert.equal(caps.reasoning, true);
  });

  it("resolves JetBrainsExecutor for jetbrains, jb, grazie, and junie", () => {
    for (const key of ["jetbrains", "jb", "grazie", "junie"]) {
      const exec = getExecutor(key);
      assert.ok(exec instanceof JetBrainsExecutor, `${key} should resolve to JetBrainsExecutor`);
    }
  });

  it("builds Grazie headers and transforms request payload safely", () => {
    const exec = new JetBrainsExecutor();
    const headers = exec.buildHeaders({ providerSpecificData: { grazieJwt: "jwt-123" } }, true);
    assert.equal(headers["Grazie-Authenticate-JWT"], "jwt-123");
    assert.equal(headers["X-Forced-License-Free"], "2");
    assert.equal(headers["Accept"], "text/event-stream");
    assert.deepEqual(JSON.parse(headers["Grazie-Agent"]), { name: "Pulse", version: "1" });

    const nonStreamBody = exec.transformRequest(
      "jb/gpt-6-luna",
      {
        model: "jb/gpt-6-luna",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 100,
        tools: [],
        functions: [],
        stream_options: { include_usage: true },
      },
      false,
      {}
    );
    assert.equal(nonStreamBody.model, "gpt-6-luna");
    assert.equal(nonStreamBody.max_tokens, undefined);
    assert.equal(nonStreamBody.max_completion_tokens, 4096);
    assert.equal(nonStreamBody.tools, undefined);
    assert.equal(nonStreamBody.functions, undefined);
    assert.equal(nonStreamBody.stream_options, undefined);
    assert.equal(nonStreamBody.reasoning_effort, undefined);

    const streamToolsBody = exec.transformRequest(
      "gpt-6-luna",
      {
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 8192,
        tools: [{ type: "function", function: { name: "ping", parameters: {} } }],
      },
      true,
      {}
    );
    assert.equal(streamToolsBody.max_completion_tokens, 8192);
    assert.equal(streamToolsBody.stream, true);
    assert.deepEqual(streamToolsBody.stream_options, { include_usage: true });
    assert.equal(streamToolsBody.reasoning_effort, "none");
  });

  it("blocks oversized payloads >5.2M chars pre-flight with 400 context_length_exceeded", async () => {
    const exec = new JetBrainsExecutor();
    const huge = "x".repeat(5_200_005);
    const res = await exec.execute({
      model: "gpt-6-luna",
      body: { messages: [{ role: "user", content: huge }] },
      stream: false,
      credentials: { providerSpecificData: { grazieJwt: "jwt-123" } },
    });
    assert.equal(res.response.status, 400);
    const json = await res.response.json();
    assert.equal(json.error.code, "context_length_exceeded");
  });

  it("detects expiring grazieJwt in needsRefresh and refreshes via refreshCredentials", async () => {
    const exec = new JetBrainsExecutor();
    const soonExp = Math.floor(Date.now() / 1000) + 60;
    const farExp = Math.floor(Date.now() / 1000) + 7200;

    assert.equal(
      exec.needsRefresh({
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        providerSpecificData: { grazieJwt: makeJwt({ exp: soonExp }) },
      }),
      true
    );
    assert.equal(
      exec.needsRefresh({
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        providerSpecificData: { grazieJwt: makeJwt({ exp: farExp }) },
      }),
      false
    );

    const freshJwt = makeJwt({ exp: farExp, ownerEmail: "dev@example.com" });
    const freshId = makeJwt({ email: "dev@example.com", sub: "u1" });
    globalThis.fetch = async (url) => {
      if (String(url).includes("oauth.account.jetbrains.com/oauth2/token")) {
        return new Response(
          JSON.stringify({
            access_token: "acc-new",
            refresh_token: "rt-new",
            id_token: freshId,
            expires_in: 300,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (String(url).includes("license/obtain/grazie-lite")) {
        return new Response(
          JSON.stringify({ license: { licenseId: "GZL-1" }, token: freshJwt }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const refreshed = await exec.refreshCredentials({ refreshToken: "rt-old" }, console);
    assert.ok(refreshed);
    assert.equal(refreshed.accessToken, "acc-new");
    assert.equal(refreshed.refreshToken, "rt-new");
    assert.equal(refreshed.providerSpecificData.grazieJwt, freshJwt);
    assert.equal(refreshed.providerSpecificData.licenseId, "GZL-1");
    assert.ok(refreshed.expiresIn > 7000, "expiresIn should track grazieJwt exp");
  });

  it("preserves usage-only SSE chunks in hasValuableContent", () => {
    assert.equal(
      hasValuableContent({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }, FORMATS.OPENAI),
      true
    );
  });

  it("resolves host-specific keep-alive timeouts (Google 90s, JetBrains 60s, default 4s)", () => {
    assert.deepEqual(resolveKeepAliveTimeouts("https://cloudcode-pa.googleapis.com/v1"), {
      keepAliveTimeout: GOOGLE_KEEPALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: GOOGLE_KEEPALIVE_TIMEOUT_MS,
    });
    assert.deepEqual(resolveKeepAliveTimeouts("https://api.jetbrains.ai/user/v5/llm/openai/v1/chat/completions"), {
      keepAliveTimeout: JETBRAINS_KEEPALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: JETBRAINS_KEEPALIVE_TIMEOUT_MS,
    });
    assert.deepEqual(resolveKeepAliveTimeouts("https://api.openai.com/v1/chat/completions"), {
      keepAliveTimeout: DEFAULT_KEEPALIVE_TIMEOUT_MS,
      keepAliveMaxTimeout: DEFAULT_KEEPALIVE_TIMEOUT_MS,
    });
  });

  it("builds JetBrains PKCE auth URL and maps base64url JWT claims", () => {
    const authUrl = jetbrainsOAuth.buildAuthUrl(
      jetbrainsOAuth.config,
      "http://localhost:21008/callback",
      "st-1",
      "ch-1"
    );
    const parsed = new URL(authUrl);
    assert.equal(parsed.searchParams.get("client_id"), "junie-cli");
    assert.equal(parsed.searchParams.get("redirect_uri"), "http://localhost:62345");
    assert.equal(parsed.searchParams.get("code_challenge"), "ch-1");

    const exp = Math.floor(Date.now() / 1000) + 14400;
    const mapped = jetbrainsOAuth.mapTokens(
      {
        access_token: "at",
        refresh_token: "rt",
        id_token: makeJwt({ email: "user@test.dev", name: "User", sub: "sub-1" }),
        expires_in: 300,
      },
      { licenseId: "GZL-9", grazieJwt: makeJwt({ exp, ownerEmail: "user@test.dev" }) }
    );
    assert.equal(mapped.email, "user@test.dev");
    assert.equal(mapped.providerSpecificData.licenseId, "GZL-9");
    assert.ok(mapped.expiresIn > 14000);
  });
});
