import { join } from "node:path";
import type { ToolHooks } from "@mastra/core/tools";
import type { AgentLike, MastraSnapshotMode, MastraSnapshotSuite, MastraSnapshotSuiteOptions, SnapshotExecutionOptions, SnapshotReport, SnapshotToolMock } from "./types";
import { SnapshotModeError } from "./errors";
import { SnapshotStore } from "./store";
import { safeSnapshotName } from "./stable";
import { SnapshotResponseCache, SnapshotServerCache } from "./cache";
import { buildToolReport, createSnapshotToolHooks } from "./tool-hooks";
import { runSnapshotEvals } from "./evals";
import type { SnapshotRunEvalsConfig, SnapshotRunEvalsResult } from "./types";

export function createMastraSnapshotSuite(name: string, options: MastraSnapshotSuiteOptions = {}): MastraSnapshotSuite {
  return new MastraSnapshotSuiteImpl(name, options);
}

class MastraSnapshotSuiteImpl implements MastraSnapshotSuite {
  readonly name: string;
  readonly mode: MastraSnapshotMode;
  readonly #store: SnapshotStore;
  readonly #cache: SnapshotServerCache;
  #toolMocks: SnapshotToolMock[] = [];
  #toolStates: NonNullable<Parameters<typeof buildToolReport>[1]>[] = [];
  #nextToolMockIndex = 0;
  #initialToolMockCount = 0;
  #llmHits: string[] = [];
  #llmMisses: string[] = [];
  #llmWrites: string[] = [];
  #toolsPrepared = false;

  constructor(name: string, options: MastraSnapshotSuiteOptions) {
    this.name = name;
    this.mode = resolveMode(options.mode);
    const file = options.file ?? join(options.dir ?? "__mastra_snapshots__", `${safeSnapshotName(name)}.json`);
    this.#store = new SnapshotStore({
      name,
      file,
      ttlPolicy: options.ttlPolicy ?? "ignore",
    });
    this.#cache = new SnapshotServerCache({
      store: this.#store,
      mode: this.mode,
      onHit: (key) => this.#llmHits.push(key),
      onMiss: (key) => this.#llmMisses.push(key),
      onWrite: (key) => this.#llmWrites.push(key),
    });
  }

  async generate<OUTPUT = unknown>(agent: AgentLike, messages: Parameters<AgentLike["generate"]>[0], options?: SnapshotExecutionOptions<OUTPUT>) {
    return agent.generate(messages, await this.executionOptions(agent, options));
  }

  async stream<OUTPUT = unknown>(agent: AgentLike, messages: Parameters<AgentLike["stream"]>[0], options?: SnapshotExecutionOptions<OUTPUT>) {
    return agent.stream(messages, await this.executionOptions(agent, options));
  }

  async executionOptions<OUTPUT = unknown>(
    agent: AgentLike,
    options: SnapshotExecutionOptions<OUTPUT> = {} as SnapshotExecutionOptions<OUTPUT>,
  ): Promise<SnapshotExecutionOptions<OUTPUT>> {
    await this.#prepareToolMocks();
    const configured = await agent.listConfiguredInputProcessors?.(options.requestContext) ?? [];
    const userOverrides = options.inputProcessors ?? [];
    const baseProcessors = [...configured, ...userOverrides];
    const inputProcessors = this.mode === "passthrough"
      ? baseProcessors
      : [
        ...baseProcessors,
        new SnapshotResponseCache({
          store: this.#store,
          mode: this.mode,
          ttl: 0,
          agentId: "mastra-snapshot",
          onHit: (key) => this.#llmHits.push(key),
          onMiss: (key) => this.#llmMisses.push(key),
          onWrite: (key) => this.#llmWrites.push(key),
        }),
      ];

    return {
      ...options,
      inputProcessors,
      hooks: this.toolMockHooks(agent, options.hooks),
    };
  }

  responseCacheBackend(): SnapshotServerCache {
    return this.#cache;
  }

  toolMockHooks(agent?: AgentLike, hooks?: ToolHooks): ToolHooks {
    let delegate: (ToolHooks & { __snapshotState?: Parameters<typeof buildToolReport>[1] }) | undefined;
    const ensureDelegate = async () => {
      if (delegate) return delegate;
      await this.#prepareToolMocks();
      const configuredHooks = agent?.getConfiguredToolHooks?.();
      delegate = createSnapshotToolHooks({
        mode: this.mode,
        initialMocks: this.#toolMocks.slice(this.#nextToolMockIndex),
        initialIndexOffset: this.#nextToolMockIndex,
        configuredHooks,
        userHooks: hooks,
        onServe: (mockIndex) => {
          this.#nextToolMockIndex = Math.max(this.#nextToolMockIndex, mockIndex + 1);
        },
        onRecord: async (mock) => {
          if (this.mode === "update") {
            this.#toolMocks.push(mock);
            await this.#store.setTools(this.#toolMocks);
            return;
          }
          this.#toolMocks.push(mock);
          await this.#store.appendTool(mock);
        },
      }) as ToolHooks & { __snapshotState?: Parameters<typeof buildToolReport>[1] };
      if (delegate.__snapshotState) {
        this.#toolStates.push(delegate.__snapshotState);
      }
      return delegate;
    };

    return {
      beforeToolCall: async (context) => (await ensureDelegate()).beforeToolCall?.(context),
      afterToolCall: async (context) => (await ensureDelegate()).afterToolCall?.(context),
    };
  }

  runEvals(config: SnapshotRunEvalsConfig): Promise<SnapshotRunEvalsResult> {
    return runSnapshotEvals(this, config);
  }

  report(): SnapshotReport {
    const aggregateState = {
      served: this.#toolStates.flatMap((state) => state.served),
      liveCalls: this.#toolStates.flatMap((state) => state.liveCalls),
      failure: this.#toolStates.find((state) => state.failure)?.failure,
    };
    return {
      ...buildToolReport(this.#toolMocks.slice(0, this.#initialToolMockCount), aggregateState),
      llm: {
        hits: [...this.#llmHits],
        misses: [...this.#llmMisses],
        writes: [...this.#llmWrites],
      },
    };
  }

  async #prepareToolMocks(): Promise<void> {
    if (this.#toolsPrepared) return;
    if (this.mode === "update") {
      this.#toolMocks = [];
      this.#nextToolMockIndex = 0;
      this.#initialToolMockCount = 0;
      await this.#store.setTools([]);
      this.#toolsPrepared = true;
      return;
    }
    this.#toolMocks = await this.#store.getTools();
    this.#nextToolMockIndex = 0;
    this.#initialToolMockCount = this.#toolMocks.length;
    this.#toolsPrepared = true;
  }
}

function resolveMode(mode: MastraSnapshotSuiteOptions["mode"]): MastraSnapshotMode {
  const resolved = mode
    ?? process.env.MASTRA_SNAPSHOT_MODE
    ?? (isTruthy(process.env.MASTRA_UPDATE_SNAPSHOTS) ? "update" : undefined)
    ?? (isTruthy(process.env.MASTRA_RECORD_SNAPSHOTS) ? "record" : undefined)
    ?? "replay";

  if (resolved === "replay" || resolved === "record" || resolved === "update" || resolved === "passthrough") {
    return resolved;
  }
  throw new SnapshotModeError(resolved);
}

function isTruthy(value: string | undefined): boolean {
  return value === "1" || value === "true" || value === "yes";
}
