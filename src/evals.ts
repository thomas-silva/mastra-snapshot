import { collectToolMocks, runEvals as mastraRunEvals } from "@mastra/core/evals";
import type { TrajectoryStep } from "@mastra/core/evals";
import type { ItemToolMock } from "@mastra/core/datasets";
import type {
  AgentLike,
  MastraSnapshotSuite,
  SnapshotRunEvalsConfig,
  SnapshotRunEvalsResult,
  SnapshotToolMock,
} from "./types";

export async function runSnapshotEvals(
  suite: MastraSnapshotSuite,
  config: SnapshotRunEvalsConfig,
): Promise<SnapshotRunEvalsResult> {
  const target = snapshotAgentForEvals(suite, config.target);
  return mastraRunEvals({
    ...config,
    target,
    concurrency: config.concurrency ?? 1,
  } as any) as Promise<SnapshotRunEvalsResult>;
}

export function snapshotAgentForEvals<TAgent extends AgentLike>(
  suite: MastraSnapshotSuite,
  agent: TAgent,
): TAgent {
  return new Proxy(agent, {
    get(target, property, receiver) {
      if (property === "generate") {
        return (messages: Parameters<AgentLike["generate"]>[0], options?: Record<string, unknown>) =>
          suite.generate(target, messages, options as any);
      }

      const value = Reflect.get(target, property, receiver);
      if (typeof value === "function") {
        return value.bind(target);
      }
      return value;
    },
  });
}

export function toMastraToolMocks(mocks: SnapshotToolMock[]): ItemToolMock[] {
  return mocks.map((mock) => ({
    toolName: mock.toolName,
    args: mock.args,
    output: mock.output,
    ...(mock.matchArgs ? { matchArgs: mock.matchArgs } : {}),
  }));
}

export function fromMastraToolMocks(mocks: ItemToolMock[]): SnapshotToolMock[] {
  return mocks.map((mock) => ({
    toolName: mock.toolName,
    args: mock.args,
    output: mock.output,
    ...(mock.matchArgs ? { matchArgs: mock.matchArgs } : {}),
  }));
}

export function collectSnapshotToolMocks(steps: TrajectoryStep[] | undefined): SnapshotToolMock[] {
  return fromMastraToolMocks(collectToolMocks(steps) as ItemToolMock[]);
}
