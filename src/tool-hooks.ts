import {
  TOOL_MOCK_EXHAUSTED,
  TOOL_MOCK_MISMATCH,
} from "@mastra/core/datasets";
import type { ToolHooks } from "@mastra/core/tools";
import type { SnapshotToolMock, ToolMockFailure } from "./types";
import type { MastraSnapshotMode } from "./types";
import { deepEqual } from "./stable";
import { SnapshotToolMockError } from "./errors";

type Served = { mockIndex: number; toolName: string; args: unknown };
type LiveCall = { toolName: string; args: unknown };

export interface SnapshotToolHookState {
  served: Served[];
  liveCalls: LiveCall[];
  failure?: ToolMockFailure;
}

export interface CreateSnapshotToolHooksOptions {
  mode: MastraSnapshotMode;
  initialMocks: SnapshotToolMock[];
  initialIndexOffset?: number;
  userHooks?: ToolHooks;
  configuredHooks?: ToolHooks;
  onServe?: (mockIndex: number) => void;
  onRecord: (mock: SnapshotToolMock) => Promise<void>;
}

export function createSnapshotToolHooks(options: CreateSnapshotToolHooksOptions): ToolHooks {
  const entries = options.initialMocks.map((mock, index) => ({
    ...mock,
    mockIndex: index + (options.initialIndexOffset ?? 0),
    consumed: false,
  }));
  const state: SnapshotToolHookState = {
    served: [],
    liveCalls: [],
  };

  const callAfterHooks = async (context: Parameters<NonNullable<ToolHooks["afterToolCall"]>>[0]) => {
    await options.configuredHooks?.afterToolCall?.(context);
    await options.userHooks?.afterToolCall?.(context);
  };

  const hooks: ToolHooks & { __snapshotState?: SnapshotToolHookState } = {
    beforeToolCall: async (context) => {
      const configuredResult = await options.configuredHooks?.beforeToolCall?.(context);
      if (configuredResult?.proceed === false) return configuredResult;
      const userResult = await options.userHooks?.beforeToolCall?.(context);
      if (userResult?.proceed === false) return userResult;

      if (options.mode === "passthrough" || options.mode === "update") {
        state.liveCalls.push({ toolName: context.toolName, args: context.input });
        return undefined;
      }

      const resolution = resolveMock(entries, context.toolName, context.input);
      if (resolution.kind === "serve") {
        options.onServe?.(resolution.mockIndex);
        state.served.push({
          mockIndex: resolution.mockIndex,
          toolName: context.toolName,
          args: context.input,
        });
        await callAfterHooks({ ...context, output: resolution.output });
        return { proceed: false, output: resolution.output };
      }

      if (options.mode === "record") {
        state.liveCalls.push({ toolName: context.toolName, args: context.input });
        return undefined;
      }

      const failure = {
        code: resolution.code,
        toolName: context.toolName,
        args: context.input,
      };
      state.failure ??= failure;
      throw new SnapshotToolMockError(failure.code, failure.toolName, failure.args);
    },

    afterToolCall: async (context) => {
      const didError = "error" in context;
      if (!didError && (options.mode === "record" || options.mode === "update")) {
        const args = isRecord(context.input) ? context.input : {};
        await options.onRecord({
          toolName: context.toolName,
          args,
          output: context.output,
          ...(context.toolName.startsWith("agent-") ? { matchArgs: "ignore" as const } : {}),
        });
      }
      await callAfterHooks(context);
    },
  };

  hooks.__snapshotState = state;
  return hooks;
}

export function buildToolReport(mocks: SnapshotToolMock[], state?: SnapshotToolHookState) {
  const servedIndexes = new Set((state?.served ?? []).map((entry) => entry.mockIndex));
  return {
    served: state?.served ?? [],
    unconsumed: mocks
      .map((mock, mockIndex) => ({ mock, mockIndex }))
      .filter(({ mockIndex }) => !servedIndexes.has(mockIndex))
      .map(({ mock, mockIndex }) => ({
        mockIndex,
        toolName: mock.toolName,
        args: mock.args,
      })),
    liveCalls: state?.liveCalls ?? [],
    ...(state?.failure ? { failure: state.failure } : {}),
  };
}

function resolveMock(
  entries: Array<SnapshotToolMock & { mockIndex: number; consumed: boolean }>,
  toolName: string,
  args: unknown,
):
  | { kind: "serve"; mockIndex: number; output: unknown }
  | { kind: "fail"; code: typeof TOOL_MOCK_MISMATCH | typeof TOOL_MOCK_EXHAUSTED } {
  const candidates = entries.filter((entry) => entry.toolName === toolName);
  if (candidates.length === 0) return { kind: "fail", code: TOOL_MOCK_MISMATCH };

  const argsMatch = (entry: SnapshotToolMock) => entry.matchArgs === "ignore" || deepEqual(entry.args, args);
  const next = candidates.find((entry) => !entry.consumed && argsMatch(entry));
  if (next) {
    next.consumed = true;
    return { kind: "serve", mockIndex: next.mockIndex, output: next.output };
  }

  return {
    kind: "fail",
    code: candidates.some(argsMatch) ? TOOL_MOCK_EXHAUSTED : TOOL_MOCK_MISMATCH,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
