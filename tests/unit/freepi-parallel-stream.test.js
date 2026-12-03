import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("./helpers/alias-hook.mjs", import.meta.url);
import {
  acquireFreePiQueueLock,
  isFreePiSlotAvailable,
  getFreePiQueueStats,
  reserveFreePiSlot,
  evictFreePiSlot,
} from "../../open-sse/executors/freepi.js";
const {
  deriveConversationKey,
} = await import("../../src/sse/services/conversationAffinity.js");

describe("FreePI Non-Queuing Parallel Stream Tests", () => {
  it("tracks in-flight counts accurately and releases immediately with zero settling delay", async () => {
    const testId = "conn-test-slot-1";
    evictFreePiSlot(testId);

    assert.equal(isFreePiSlotAvailable(testId), true);
    const stats0 = getFreePiQueueStats(testId);
    assert.equal(stats0.running, false);
    assert.equal(stats0.waitingCount, 0);

    const release = await acquireFreePiQueueLock(testId);
    assert.equal(isFreePiSlotAvailable(testId), false);
    const stats1 = getFreePiQueueStats(testId);
    assert.equal(stats1.running, true);
    assert.equal(stats1.activeCount, 1);
    assert.equal(stats1.waitingCount, 0);

    await release();
    assert.equal(isFreePiSlotAvailable(testId), true);
    evictFreePiSlot(testId);
  });

  it("never queues or blocks concurrent requests on the same account", async () => {
    const testId = "conn-noqueue-parallel";
    evictFreePiSlot(testId);

    const releases = await Promise.all([
      acquireFreePiQueueLock(testId),
      acquireFreePiQueueLock(testId),
      acquireFreePiQueueLock(testId),
      acquireFreePiQueueLock(testId),
      acquireFreePiQueueLock(testId),
    ]);

    const stats = getFreePiQueueStats(testId);
    assert.equal(stats.running, true);
    assert.equal(stats.activeCount, 5);
    assert.equal(stats.waitingCount, 0);

    await Promise.all(releases.map((r) => r()));
    assert.equal(isFreePiSlotAvailable(testId), true);
    evictFreePiSlot(testId);
  });

  it("rejects immediately when signal is already aborted", async () => {
    const testId = "conn-abort-test";
    evictFreePiSlot(testId);
    const ac = new AbortController();
    ac.abort();

    await assert.rejects(
      async () => acquireFreePiQueueLock(testId, ac.signal),
      (err) => /aborted/i.test(err.message)
    );
    evictFreePiSlot(testId);
  });

  it("isolates conversation affinity keys across models with identical prompt", () => {
    const prompt = "Risiko: flash sale menyebabkan oversell";
    const models = ["fp/glm-5.3-flash", "fp/deepseek-v4.1-flash", "fp/particle"];
    const keys = models.map((model) =>
      deriveConversationKey({
        body: { model, messages: [{ role: "user", content: prompt }] },
        clientIp: "127.0.0.1",
      })
    );
    assert.equal(new Set(keys).size, models.length);
  });

  it("distributes concurrent new requests evenly across 3 FreePI accounts via least-loaded reservation", async () => {
    const acc1 = "tok-freepi-1";
    const acc2 = "tok-freepi-2";
    const acc3 = "tok-freepi-3";
    evictFreePiSlot(acc1);
    evictFreePiSlot(acc2);
    evictFreePiSlot(acc3);

    const accounts = [
      { id: "conn-1", token: acc1 },
      { id: "conn-2", token: acc2 },
      { id: "conn-3", token: acc3 },
    ];

    const pickLeastLoaded = () => {
      let best = accounts[0];
      let bestLoad = Infinity;
      for (const acc of accounts) {
        const pressure = getFreePiQueueStats(acc.token);
        if (pressure.totalLoad < bestLoad) {
          best = acc;
          bestLoad = pressure.totalLoad;
        }
      }
      reserveFreePiSlot(best.token);
      return best;
    };

    const picks = Array.from({ length: 6 }, () => pickLeastLoaded());
    assert.deepEqual(picks.map((p) => p.id), ["conn-1", "conn-2", "conn-3", "conn-1", "conn-2", "conn-3"]);

    evictFreePiSlot(acc1);
    evictFreePiSlot(acc2);
    evictFreePiSlot(acc3);
  });
});
