import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SnapshotServerCache, SnapshotResponseCache } from "./cache";
import { SnapshotStore } from "./store";
import { SnapshotMissingError } from "./errors";

async function withTempFile<T>(fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "mastra-snapshot-"));
  try {
    return await fn(join(dir, "suite.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("SnapshotServerCache", () => {
  test("implements scalar cache operations against disk snapshots", async () => {
    await withTempFile(async (file) => {
      const store = new SnapshotStore({ name: "cache", file, ttlPolicy: "ignore" });
      const cache = new SnapshotServerCache({ store, mode: "record" });
      const value = { chunks: [{ type: "text", payload: { text: "hello" } }] };

      await cache.set("key", value, 1000);
      expect(await cache.get("key")).toEqual(value);

      const replay = new SnapshotServerCache({
        store: new SnapshotStore({ name: "cache", file, ttlPolicy: "ignore" }),
        mode: "replay",
      });
      expect(await replay.get("key")).toEqual(value);

      await replay.delete("key");
      await expect(replay.get("key")).rejects.toBeInstanceOf(SnapshotMissingError);
    });
  });

  test("clears LLM cache entries without deleting tool snapshots", async () => {
    await withTempFile(async (file) => {
      const store = new SnapshotStore({ name: "cache", file, ttlPolicy: "ignore" });
      const cache = new SnapshotServerCache({ store, mode: "record" });

      await cache.set("key", { chunks: [{ type: "text", payload: { text: "hello" } }] }, 1000);
      await store.appendTool({ toolName: "lookup", args: { id: "1" }, output: { name: "Ada" } });

      await cache.clear();

      expect(await store.getLlm("key")).toBeUndefined();
      expect(await store.getTools()).toEqual([
        { toolName: "lookup", args: { id: "1" }, output: { name: "Ada" } },
      ]);
    });
  });

  test("implements list and counter methods required by MastraServerCache", async () => {
    await withTempFile(async (file) => {
      const cache = new SnapshotServerCache({
        store: new SnapshotStore({ name: "cache", file, ttlPolicy: "ignore" }),
        mode: "record",
      });

      await cache.listPush("events", "a");
      await cache.listPush("events", "b");

      expect(await cache.listLength("events")).toBe(2);
      expect(await cache.listFromTo("events", 0)).toEqual(["a", "b"]);
      expect(await cache.listFromTo("events", 0, 0)).toEqual(["a"]);
      expect(await cache.increment("counter")).toBe(1);
      expect(await cache.increment("counter")).toBe(2);
    });
  });
});

describe("SnapshotResponseCache", () => {
  test("fails before a live model call in replay mode when an LLM snapshot is missing", async () => {
    await withTempFile(async (file) => {
      const processor = new SnapshotResponseCache({
        store: new SnapshotStore({ name: "llm", file, ttlPolicy: "ignore" }),
        mode: "replay",
      });

      await expect(processor.processLLMRequest({
        prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
        model: { provider: "test", modelId: "fake", specificationVersion: "v2" },
        stepNumber: 0,
        steps: [],
        state: {},
        abort: (reason?: string) => {
          throw new Error(reason);
        },
        retryCount: 0,
      } as any)).rejects.toBeInstanceOf(SnapshotMissingError);
    });
  });

  test("does not record failed LLM chunks", async () => {
    await withTempFile(async (file) => {
      const store = new SnapshotStore({ name: "llm", file, ttlPolicy: "ignore" });
      const processor = new SnapshotResponseCache({
        store,
        mode: "record",
      });

      await processor.processLLMResponse({
        chunks: [
          { type: "finish", payload: { finishReason: "content-filter" } },
        ],
        model: { provider: "test", modelId: "fake", specificationVersion: "v2" },
        stepNumber: 0,
        steps: [],
        state: { pendingSnapshotCacheKey: "failed-key" },
        fromCache: false,
      } as any);

      expect(await store.getLlm("failed-key")).toBeUndefined();
    });
  });
});
