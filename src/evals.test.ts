import { describe, expect, test } from "bun:test";
import {
  collectSnapshotToolMocks,
  fromMastraToolMocks,
  snapshotAgentForEvals,
  toMastraToolMocks,
} from "./evals";
import type { MastraSnapshotSuite } from "./types";

describe("eval adapters", () => {
  test("snapshotAgentForEvals intercepts generate and preserves method binding", async () => {
    const calls: unknown[] = [];
    const agent = {
      id: "agent",
      value: 42,
      generate: async (_messages?: unknown, _options?: unknown) => ({ text: "live" }),
      stream: async () => ({ text: "stream" }),
      getValue() {
        return this.value;
      },
    };
    const suite = {
      generate: async (_agent: unknown, messages: unknown, options: unknown) => {
        calls.push({ messages, options });
        return { text: "snapshotted" };
      },
    } as MastraSnapshotSuite;

    const proxy = snapshotAgentForEvals(suite, agent);

    expect(await proxy.generate("hello", { temperature: 0 } as any)).toEqual({ text: "snapshotted" });
    expect(proxy.getValue()).toBe(42);
    expect(calls).toEqual([{ messages: "hello", options: { temperature: 0 } }]);
  });

  test("converts to and from Mastra item tool mocks", () => {
    const mocks = [
      { toolName: "lookup", args: { id: "1" }, output: { name: "Ada" } },
      { toolName: "agent-researcher", args: {}, output: { text: "done" }, matchArgs: "ignore" as const },
    ];

    expect(fromMastraToolMocks(toMastraToolMocks(mocks))).toEqual(mocks);
  });

  test("collects snapshot tool mocks from Mastra trajectory steps", () => {
    expect(collectSnapshotToolMocks([
      {
        stepType: "tool_call",
        name: "tool: 'lookup'",
        toolArgs: { id: "1" },
        toolResult: { name: "Ada" },
      },
      {
        stepType: "tool_call",
        name: "agent-researcher",
        toolArgs: { prompt: "research" },
        toolResult: { text: "done" },
      },
    ] as any)).toEqual([
      { toolName: "lookup", args: { id: "1" }, output: { name: "Ada" } },
      {
        toolName: "agent-researcher",
        args: { prompt: "research" },
        output: { text: "done" },
        matchArgs: "ignore",
      },
    ]);
  });
});
