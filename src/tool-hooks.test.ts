import { describe, expect, test } from "bun:test";
import {
  TOOL_MOCK_EXHAUSTED,
  TOOL_MOCK_MISMATCH,
} from "@mastra/core/datasets";
import { createSnapshotToolHooks, buildToolReport } from "./tool-hooks";
import { SnapshotToolMockError } from "./errors";
import type { SnapshotToolMock } from "./types";

function context(toolName: string, input: unknown) {
  return { toolName, input, context: {}, metadata: {} } as any;
}

describe("createSnapshotToolHooks", () => {
  test("replays matching mocks in order and reports unconsumed mocks", async () => {
    const mocks: SnapshotToolMock[] = [
      { toolName: "weather", args: { city: "Denver" }, output: { temp: 72 } },
      { toolName: "weather", args: { city: "Seattle" }, output: { temp: 55 } },
    ];
    const hooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: mocks,
      onRecord: async () => {},
    }) as any;

    const result = await hooks.beforeToolCall(context("weather", { city: "Denver" }));

    expect(result).toEqual({ proceed: false, output: { temp: 72 } });
    expect(buildToolReport(mocks, hooks.__snapshotState)).toMatchObject({
      served: [{ mockIndex: 0, toolName: "weather", args: { city: "Denver" } }],
      unconsumed: [{ mockIndex: 1, toolName: "weather", args: { city: "Seattle" } }],
      liveCalls: [],
    });
  });

  test("supports ignore-args matching for sub-agent delegation style mocks", async () => {
    const hooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: [
        { toolName: "agent-researcher", args: {}, output: { text: "done" }, matchArgs: "ignore" },
      ],
      onRecord: async () => {},
    });

    expect(await hooks.beforeToolCall?.(context("agent-researcher", { prompt: "new prompt" }))).toEqual({
      proceed: false,
      output: { text: "done" },
    });
  });

  test("throws mismatch and exhausted failures in replay mode", async () => {
    const hooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: [
        { toolName: "weather", args: { city: "Denver" }, output: { temp: 72 } },
      ],
      onRecord: async () => {},
    });

    await expect(hooks.beforeToolCall?.(context("weather", { city: "Boston" })))
      .rejects.toMatchObject({ code: TOOL_MOCK_MISMATCH });

    const exhaustedHooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: [
        { toolName: "weather", args: { city: "Denver" }, output: { temp: 72 } },
      ],
      onRecord: async () => {},
    });

    await exhaustedHooks.beforeToolCall?.(context("weather", { city: "Denver" }));
    await expect(exhaustedHooks.beforeToolCall?.(context("weather", { city: "Denver" })))
      .rejects.toMatchObject({ code: TOOL_MOCK_EXHAUSTED });
  });

  test("records live outputs in record mode and calls user hooks", async () => {
    const recorded: SnapshotToolMock[] = [];
    const calls: string[] = [];
    const hooks = createSnapshotToolHooks({
      mode: "record",
      initialMocks: [],
      userHooks: {
        beforeToolCall: async () => {
          calls.push("before");
        },
        afterToolCall: async () => {
          calls.push("after");
        },
      },
      onRecord: async (mock) => {
        recorded.push(mock);
      },
    });

    expect(await hooks.beforeToolCall?.(context("weather", { city: "Denver" }))).toBeUndefined();
    await hooks.afterToolCall?.({ ...context("weather", { city: "Denver" }), output: { temp: 72 } });

    expect(recorded).toEqual([
      { toolName: "weather", args: { city: "Denver" }, output: { temp: 72 } },
    ]);
    expect(calls).toEqual(["before", "after"]);
  });

  test("does not record failed tool calls", async () => {
    const recorded: SnapshotToolMock[] = [];
    const hooks = createSnapshotToolHooks({
      mode: "record",
      initialMocks: [],
      onRecord: async (mock) => {
        recorded.push(mock);
      },
    });

    await hooks.afterToolCall?.({
      ...context("weather", { city: "Denver" }),
      error: new Error("tool failed"),
    });

    expect(recorded).toEqual([]);
  });

  test("served mocks manually call after hooks", async () => {
    const calls: unknown[] = [];
    const hooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: [
        { toolName: "weather", args: { city: "Denver" }, output: { temp: 72 } },
      ],
      userHooks: {
        afterToolCall: async (ctx) => {
          calls.push(ctx.output);
        },
      },
      onRecord: async () => {},
    });

    await hooks.beforeToolCall?.(context("weather", { city: "Denver" }));

    expect(calls).toEqual([{ temp: 72 }]);
  });

  test("throws SnapshotToolMockError for missing tools in replay mode", async () => {
    const hooks = createSnapshotToolHooks({
      mode: "replay",
      initialMocks: [],
      onRecord: async () => {},
    });

    await expect(hooks.beforeToolCall?.(context("unknown", {}))).rejects.toBeInstanceOf(SnapshotToolMockError);
  });
});
