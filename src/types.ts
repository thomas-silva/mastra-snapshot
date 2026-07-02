import type { CachedLLMStepResponse, InputProcessorOrWorkflow } from "@mastra/core/processors";
import type { ToolHooks } from "@mastra/core/tools";
import type { AgentExecutionOptions } from "@mastra/core/agent";
import type { MessageListInput } from "@mastra/core/agent/message-list";
import type { AgentScorerConfig, ScorerEntry } from "@mastra/core/evals";
import type { MastraScorer } from "@mastra/core/evals";
import type { ToolMockFailureCode, ToolMockMatchArgs, ToolMockReport } from "@mastra/core/datasets";

export type MastraSnapshotMode = "replay" | "record" | "update" | "passthrough";

export interface SnapshotToolMock {
  toolName: string;
  args: Record<string, unknown>;
  output: unknown;
  matchArgs?: ToolMockMatchArgs;
}

export interface SnapshotLlmEntry {
  value: CachedLLMStepResponse;
  updatedAt: string;
  ttlMs?: number;
  expiresAt?: string;
}

export interface SnapshotStoreData {
  version: 1;
  name: string;
  llm: Record<string, SnapshotLlmEntry>;
  tools: SnapshotToolMock[];
}

export interface SnapshotReport extends ToolMockReport {
  llm: {
    hits: string[];
    misses: string[];
    writes: string[];
  };
}

export interface MastraSnapshotSuiteOptions {
  mode?: MastraSnapshotMode;
  dir?: string;
  file?: string;
  ttlPolicy?: "ignore" | "honor";
}

export type AgentLike = {
  generate(messages: MessageListInput, options?: Record<string, unknown>): Promise<unknown>;
  stream(messages: MessageListInput, options?: Record<string, unknown>): Promise<unknown>;
  listConfiguredInputProcessors?: (requestContext?: unknown) => Promise<InputProcessorOrWorkflow[]>;
  getConfiguredToolHooks?: () => ToolHooks | undefined;
};

export type SnapshotExecutionOptions<OUTPUT = unknown> = AgentExecutionOptions<OUTPUT> & {
  inputProcessors?: InputProcessorOrWorkflow[];
  hooks?: ToolHooks;
};

export interface MastraSnapshotSuite {
  readonly name: string;
  readonly mode: MastraSnapshotMode;
  generate<OUTPUT = unknown>(
    agent: AgentLike,
    messages: MessageListInput,
    options?: SnapshotExecutionOptions<OUTPUT>,
  ): Promise<unknown>;
  stream<OUTPUT = unknown>(
    agent: AgentLike,
    messages: MessageListInput,
    options?: SnapshotExecutionOptions<OUTPUT>,
  ): Promise<unknown>;
  executionOptions<OUTPUT = unknown>(
    agent: AgentLike,
    options?: SnapshotExecutionOptions<OUTPUT>,
  ): Promise<SnapshotExecutionOptions<OUTPUT>>;
  responseCacheBackend(): import("./cache").SnapshotServerCache;
  toolMockHooks(agent?: AgentLike, hooks?: ToolHooks): ToolHooks;
  runEvals(config: SnapshotRunEvalsConfig): Promise<SnapshotRunEvalsResult>;
  report(): SnapshotReport;
}

export interface ToolMockFailure {
  code: ToolMockFailureCode;
  toolName: string;
  args: unknown;
}

export interface SnapshotRunEvalsDataItem {
  input: unknown;
  groundTruth?: unknown;
  expectedTrajectory?: unknown;
  requestContext?: unknown;
  [key: string]: unknown;
}

export interface SnapshotRunEvalsConfig {
  data: SnapshotRunEvalsDataItem[];
  scorers: ScorerEntry[] | AgentScorerConfig;
  target: AgentLike;
  gates?: MastraScorer<any, any, any, any>[];
  targetOptions?: Omit<AgentExecutionOptions<any>, "scorers" | "returnScorerData" | "requestContext">;
  onItemComplete?: (params: {
    item: SnapshotRunEvalsDataItem;
    targetResult: unknown;
    scorerResults: Record<string, unknown>;
  }) => void | Promise<void>;
  concurrency?: number;
}

export interface SnapshotRunEvalsResult {
  scores: Record<string, unknown>;
  summary: {
    totalItems: number;
  };
  verdict?: "passed" | "scored" | "failed";
  gateResults?: Array<{
    id: string;
    passed: boolean;
    score: number;
  }>;
  thresholdResults?: Array<{
    id: string;
    passed: boolean;
    averageScore: number;
    threshold: unknown;
  }>;
}
