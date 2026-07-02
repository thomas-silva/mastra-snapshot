import { MastraServerCache } from "@mastra/core/cache";
import {
  buildResponseCacheKey,
  DEFAULT_RESPONSE_CACHE_TTL_SECONDS,
  RESPONSE_CACHE_CONTEXT_KEY,
} from "@mastra/core/processors";
import { MASTRA_RESOURCE_ID_KEY } from "@mastra/core/request-context";
import type {
  CachedLLMStepResponse,
  ProcessLLMRequestArgs,
  ProcessLLMRequestResult,
  ProcessLLMResponseArgs,
  Processor,
} from "@mastra/core/processors";
import type { ResponseCacheContextOptions, ResponseCacheKeyInputs } from "@mastra/core/processors";
import type { SnapshotStore } from "./store";
import type { MastraSnapshotMode } from "./types";
import { SnapshotMissingError } from "./errors";

export interface SnapshotServerCacheOptions {
  store: SnapshotStore;
  mode: MastraSnapshotMode;
  onHit?: (key: string) => void;
  onMiss?: (key: string) => void;
  onWrite?: (key: string) => void;
}

export class SnapshotServerCache extends MastraServerCache {
  readonly store: SnapshotStore;
  mode: MastraSnapshotMode;
  #lists = new Map<string, unknown[]>();
  #counters = new Map<string, number>();
  #onHit?: (key: string) => void;
  #onMiss?: (key: string) => void;
  #onWrite?: (key: string) => void;

  constructor(options: SnapshotServerCacheOptions) {
    super({ name: "mastra-snapshot-cache" });
    this.store = options.store;
    this.mode = options.mode;
    this.#onHit = options.onHit;
    this.#onMiss = options.onMiss;
    this.#onWrite = options.onWrite;
  }

  async get(key: string): Promise<unknown> {
    if (this.mode === "passthrough" || this.mode === "update") {
      this.#onMiss?.(key);
      return undefined;
    }
    const value = await this.store.getLlm(key);
    if (value) {
      this.#onHit?.(key);
      return value;
    }
    this.#onMiss?.(key);
    if (this.mode === "replay") {
      throw new SnapshotMissingError("llm", key);
    }
    return undefined;
  }

  async set(key: string, value: unknown, ttlMs?: number): Promise<void> {
    if (this.mode === "replay" || this.mode === "passthrough") return;
    await this.store.setLlm(key, value as CachedLLMStepResponse, ttlMs);
    this.#onWrite?.(key);
  }

  async listLength(key: string): Promise<number> {
    return this.#lists.get(key)?.length ?? 0;
  }

  async listPush(key: string, value: unknown): Promise<void> {
    const list = this.#lists.get(key) ?? [];
    list.push(value);
    this.#lists.set(key, list);
  }

  async listFromTo(key: string, from: number, to?: number): Promise<unknown[]> {
    const list = this.#lists.get(key) ?? [];
    return list.slice(from, to === undefined ? undefined : to + 1);
  }

  async delete(key: string): Promise<void> {
    await this.store.deleteLlm(key);
    this.#lists.delete(key);
    this.#counters.delete(key);
  }

  async clear(): Promise<void> {
    await this.store.clearLlm();
    this.#lists.clear();
    this.#counters.clear();
  }

  async increment(key: string): Promise<number> {
    const next = (this.#counters.get(key) ?? 0) + 1;
    this.#counters.set(key, next);
    return next;
  }
}

export interface SnapshotResponseCacheOptions extends SnapshotServerCacheOptions {
  ttl?: number;
  scope?: string | null;
  agentId?: string;
  key?: string | ((inputs: ResponseCacheKeyInputs) => string | Promise<string>);
  bust?: boolean;
}

export class SnapshotResponseCache implements Processor<"mastra-snapshot/response-cache"> {
  readonly id = "mastra-snapshot/response-cache";
  readonly name = "Mastra Snapshot Response Cache";
  readonly cache: SnapshotServerCache;
  readonly #options: Omit<SnapshotResponseCacheOptions, "store" | "mode" | "onHit" | "onMiss" | "onWrite">;

  constructor(options: SnapshotResponseCacheOptions) {
    this.cache = new SnapshotServerCache(options);
    this.#options = options;
  }

  async processLLMRequest(args: ProcessLLMRequestArgs): Promise<ProcessLLMRequestResult> {
    delete args.state.pendingSnapshotCacheKey;
    if (this.cache.mode === "passthrough") return undefined;

    const key = await this.deriveKey(args);
    const ttl = this.#options.ttl ?? DEFAULT_RESPONSE_CACHE_TTL_SECONDS;
    if (this.#options.bust || this.cache.mode === "update") {
      args.state.pendingSnapshotCacheKey = key;
      args.state.pendingSnapshotCacheTtl = ttl;
      return undefined;
    }

    const cached = await this.cache.get(key) as CachedLLMStepResponse | undefined;
    if (cached?.chunks?.length) {
      return { response: cached };
    }

    args.state.pendingSnapshotCacheKey = key;
    args.state.pendingSnapshotCacheTtl = ttl;
    return undefined;
  }

  async processLLMResponse(args: ProcessLLMResponseArgs): Promise<void> {
    if (args.fromCache || this.cache.mode === "replay" || this.cache.mode === "passthrough") return;
    const key = args.state.pendingSnapshotCacheKey;
    if (typeof key !== "string") return;
    if (containsFailureChunk(args.chunks)) return;
    const ttl = typeof args.state.pendingSnapshotCacheTtl === "number"
      ? args.state.pendingSnapshotCacheTtl
      : DEFAULT_RESPONSE_CACHE_TTL_SECONDS;
    await this.cache.set(key, {
      chunks: args.chunks,
      warnings: args.warnings,
      request: args.request,
      rawResponse: args.rawResponse,
    }, ttl * 1000);
  }

  private async deriveKey(args: ProcessLLMRequestArgs): Promise<string> {
    const perCall = args.requestContext?.get(RESPONSE_CACHE_CONTEXT_KEY) as ResponseCacheContextOptions | undefined;
    const merged = { ...this.#options, ...perCall };
    const scope = merged.scope === undefined
      ? args.requestContext?.get(MASTRA_RESOURCE_ID_KEY) as string | undefined
      : merged.scope;
    const inputs: ResponseCacheKeyInputs = {
      agentId: merged.agentId ?? "mastra-snapshot-response-cache",
      scope,
      model: {
        provider: args.model.provider,
        modelId: args.model.modelId,
        specVersion: args.model.specificationVersion,
      },
      prompt: args.prompt,
      stepNumber: args.stepNumber,
    };

    if (typeof merged.key === "string") return merged.key;
    if (typeof merged.key === "function") return merged.key(inputs);
    return buildResponseCacheKey(inputs);
  }
}

function containsFailureChunk(chunks: CachedLLMStepResponse["chunks"]): boolean {
  for (const chunk of chunks) {
    if (chunk.type === "error" || chunk.type === "tripwire") return true;
    if (chunk.type === "finish" && isRecord(chunk.payload)) {
      const reason = chunk.payload.finishReason;
      if (typeof reason === "string" && reason !== "stop" && reason !== "length" && reason !== "tool-calls") {
        return true;
      }
    }
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
