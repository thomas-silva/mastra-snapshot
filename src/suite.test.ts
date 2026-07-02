import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createMastraSnapshotSuite } from "./suite";
import { SnapshotResponseCache } from "./cache";

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "mastra-snapshot-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("createMastraSnapshotSuite", () => {
  test("injects configured processors, user processors, snapshot response cache, and hooks at call time", async () => {
    await withTempDir(async (dir) => {
      const configuredProcessor = { id: "configured", processInput: ({ messageList }: any) => messageList };
      const userProcessor = { id: "user", processInput: ({ messageList }: any) => messageList };
      let receivedOptions: any;
      const agent = {
        listConfiguredInputProcessors: async () => [configuredProcessor],
        getConfiguredToolHooks: () => undefined,
        generate: async (_messages: unknown, options: unknown) => {
          receivedOptions = options;
          return { text: "ok" };
        },
        stream: async () => ({ text: Promise.resolve("ok") }),
      };
      const suite = createMastraSnapshotSuite("suite", { mode: "record", dir });

      await suite.generate(agent, "hello", { inputProcessors: [userProcessor] } as any);

      expect(receivedOptions.inputProcessors[0]).toBe(configuredProcessor);
      expect(receivedOptions.inputProcessors[1]).toBe(userProcessor);
      expect(receivedOptions.inputProcessors[2]).toBeInstanceOf(SnapshotResponseCache);
      expect(receivedOptions.hooks.beforeToolCall).toBeFunction();
      expect(receivedOptions.hooks.afterToolCall).toBeFunction();
    });
  });

  test("records tool outputs through suite hooks and replays them in a later suite", async () => {
    await withTempDir(async (dir) => {
      const recorder = createMastraSnapshotSuite("suite", { mode: "record", dir });
      const recordHooks = recorder.toolMockHooks();

      await recordHooks.beforeToolCall?.({ toolName: "lookup", input: { id: "1" }, context: {} } as any);
      await recordHooks.afterToolCall?.({
        toolName: "lookup",
        input: { id: "1" },
        context: {},
        output: { name: "Ada" },
      } as any);

      const replay = createMastraSnapshotSuite("suite", { mode: "replay", dir });
      const replayHooks = replay.toolMockHooks();

      expect(await replayHooks.beforeToolCall?.({
        toolName: "lookup",
        input: { id: "1" },
        context: {},
      } as any)).toEqual({ proceed: false, output: { name: "Ada" } });
    });
  });

  test("does not report newly recorded tool snapshots as unconsumed", async () => {
    await withTempDir(async (dir) => {
      const recorder = createMastraSnapshotSuite("suite", { mode: "record", dir });
      const hooks = recorder.toolMockHooks();

      await hooks.beforeToolCall?.({ toolName: "lookup", input: { id: "1" }, context: {} } as any);
      await hooks.afterToolCall?.({
        toolName: "lookup",
        input: { id: "1" },
        context: {},
        output: { name: "Ada" },
      } as any);

      expect(recorder.report()).toMatchObject({
        served: [],
        unconsumed: [],
        liveCalls: [{ toolName: "lookup", args: { id: "1" } }],
      });
    });
  });

  test("consumes tool snapshots across separate hook instances in suite order", async () => {
    await withTempDir(async (dir) => {
      const recorder = createMastraSnapshotSuite("suite", { mode: "record", dir });
      for (const [id, output] of [["1", "Ada"], ["2", "Grace"]] as const) {
        const hooks = recorder.toolMockHooks();
        await hooks.beforeToolCall?.({ toolName: "lookup", input: { id }, context: {} } as any);
        await hooks.afterToolCall?.({
          toolName: "lookup",
          input: { id },
          context: {},
          output: { name: output },
        } as any);
      }

      const replay = createMastraSnapshotSuite("suite", { mode: "replay", dir });

      expect(await replay.toolMockHooks().beforeToolCall?.({
        toolName: "lookup",
        input: { id: "1" },
        context: {},
      } as any)).toEqual({ proceed: false, output: { name: "Ada" } });

      expect(await replay.toolMockHooks().beforeToolCall?.({
        toolName: "lookup",
        input: { id: "2" },
        context: {},
      } as any)).toEqual({ proceed: false, output: { name: "Grace" } });
    });
  });
});
