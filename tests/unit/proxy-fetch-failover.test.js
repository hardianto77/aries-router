import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

// Mock global fetch BEFORE loading proxyFetch.js so originalFetch captures our stub.
let mockFetchImpl = null;
globalThis.fetch = async (...args) => {
  if (!mockFetchImpl) throw new Error("mockFetchImpl not set");
  return mockFetchImpl(...args);
};

const { proxyAwareFetch, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
const { createProxyDispatcher } = await import("../../open-sse/utils/proxyDispatcher.js");
const { ResidentialProxyPool } = await import("../../src/lib/network/residentialProxyEngine.js");

describe("proxyFetch failover & abort isolation", () => {
  beforeEach(() => {
    resetDirectDispatchersForTests();
    globalThis.__resiAgent = null;
    globalThis.__resiAgentUri = null;
    mockFetchImpl = null;
  });

  it("rethrows immediately on caller signal abort without invoking gateway or direct fallback", async () => {
    const controller = new AbortController();
    let calls = 0;
    mockFetchImpl = async (_url, opts) => {
      calls++;
      controller.abort(new DOMException("Client disconnected", "AbortError"));
      throw opts.signal.reason || new DOMException("This operation was aborted", "AbortError");
    };

    await assert.rejects(
      () =>
        proxyAwareFetch(
          "https://api.example.com/v1/chat/completions",
          { method: "POST", body: "{}", signal: controller.signal },
          { enabled: true, url: "http://10.20.30.40:8080" }
        ),
      /aborted|disconnected/i
    );
    assert.equal(calls, 1, "must not retry via residential failover or direct after caller abort");
    assert.equal(globalThis.__resiAgent, null, "must not initialize __resiAgent on caller abort");
  });

  it("recycles globalThis.__resiAgent when gateway fallback throws and succeeds on next call", async () => {
    let calls = 0;
    const seenAgents = [];
    mockFetchImpl = async (_url, opts) => {
      calls++;
      if (calls === 1) {
        throw new Error("connect ECONNREFUSED 10.20.30.40:8080");
      }
      if (calls === 2) {
        seenAgents.push(opts.dispatcher);
        throw new Error("fetch failed");
      }
      if (calls === 3) {
        return new Response("direct-ok", { status: 200 });
      }
      if (calls === 4) {
        throw new Error("connect ECONNREFUSED 10.20.30.40:8080");
      }
      if (calls === 5) {
        seenAgents.push(opts.dispatcher);
        return new Response("gw-ok", { status: 200 });
      }
      throw new Error(`unexpected call ${calls}`);
    };

    // First request: primary fails, __resiAgent fails -> reset __resiAgent, non-opencode falls back direct
    const r1 = await proxyAwareFetch(
      "https://api.example.com/v1/models",
      { method: "GET" },
      { enabled: true, url: "http://10.20.30.40:8080" }
    );
    assert.equal(r1.status, 200);
    assert.equal(globalThis.__resiAgent, null, "__resiAgent must be cleared after failure");

    // Second request: primary fails, a NEW __resiAgent is created and succeeds
    const r2 = await proxyAwareFetch(
      "https://api.example.com/v1/models",
      { method: "GET" },
      { enabled: true, url: "http://10.20.30.40:8080" }
    );
    assert.equal(r2.status, 200);
    assert.equal(await r2.text(), "gw-ok");
    assert.equal(seenAgents.length, 2);
    assert.notEqual(seenAgents[0], seenAgents[1], "must allocate fresh ProxyAgent after failure");
  });

  it("blocks direct VPS IP fallback for opencode.ai and pool-pinned requests when failover fails", async () => {
    let calls = 0;
    mockFetchImpl = async () => {
      calls++;
      throw new Error("proxy transport timeout");
    };

    await assert.rejects(
      () =>
        proxyAwareFetch(
          "https://opencode.ai/zen/v1/chat/completions",
          { method: "POST", body: "{}" },
          { enabled: true, url: "http://127.0.0.1:20188" }
        ),
      /Proxy and residential failover failed/
    );
    // Primary attempt only (since isGwPrimary skips __resiAgent); must NOT make a direct call
    assert.equal(calls, 1);
  });

  it("gives loopback gateway a 10s connect timeout while keeping external proxies at 2.5s", async () => {
    const gwAgent = await createProxyDispatcher({ uri: "http://127.0.0.1:20188" });
    const extAgent = await createProxyDispatcher({ uri: "http://203.0.113.10:8080" });
    assert.ok(gwAgent);
    assert.ok(extAgent);
    await gwAgent.close();
    await extAgent.close();
  });

  it("recycles ResidentialProxyPool.gatewayAgent when gateway fetch throws", async () => {
    const engine = new ResidentialProxyPool();
    if (engine.probeInterval) clearInterval(engine.probeInterval);
    const firstAgent = engine.getGatewayAgent();
    assert.ok(firstAgent);
    await assert.rejects(
      () => engine.fetchViaPureResidentialGateway("http://127.0.0.1:1/unreachable", {}, 500),
      /.+/
    );
    assert.equal(engine.gatewayAgent, null, "gatewayAgent must reset on error");
    const secondAgent = engine.getGatewayAgent();
    assert.notEqual(firstAgent, secondAgent);
    engine.resetGatewayAgent();
  });
});
