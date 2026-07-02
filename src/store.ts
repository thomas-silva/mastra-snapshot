import { mkdir, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { CachedLLMStepResponse } from "@mastra/core/processors";
import type { SnapshotLlmEntry, SnapshotStoreData, SnapshotToolMock } from "./types";
import { stableStringify } from "./stable";

export interface SnapshotStoreOptions {
  name: string;
  file: string;
  ttlPolicy: "ignore" | "honor";
}

export class SnapshotStore {
  readonly name: string;
  readonly file: string;
  readonly ttlPolicy: "ignore" | "honor";
  #data?: SnapshotStoreData;
  #writeChain = Promise.resolve();

  constructor(options: SnapshotStoreOptions) {
    this.name = options.name;
    this.file = resolve(options.file);
    this.ttlPolicy = options.ttlPolicy;
  }

  async read(): Promise<SnapshotStoreData> {
    if (this.#data) return this.#data;

    const file = Bun.file(this.file);
    if (!(await file.exists())) {
      this.#data = {
        version: 1,
        name: this.name,
        llm: {},
        tools: [],
      };
      return this.#data;
    }

    const raw = await file.text();
    const parsed = JSON.parse(raw) as SnapshotStoreData;
    this.#data = {
      version: 1,
      name: parsed.name || this.name,
      llm: parsed.llm || {},
      tools: parsed.tools || [],
    };
    return this.#data;
  }

  async getLlm(key: string): Promise<CachedLLMStepResponse | undefined> {
    const data = await this.read();
    const entry = data.llm[key];
    if (!entry) return undefined;
    if (this.ttlPolicy === "honor" && entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) {
      return undefined;
    }
    return entry.value;
  }

  async setLlm(key: string, value: CachedLLMStepResponse, ttlMs?: number): Promise<void> {
    const data = await this.read();
    const entry: SnapshotLlmEntry = {
      value,
      updatedAt: new Date().toISOString(),
    };
    if (ttlMs !== undefined) {
      entry.ttlMs = ttlMs;
      if (this.ttlPolicy === "honor" && ttlMs > 0) {
        entry.expiresAt = new Date(Date.now() + ttlMs).toISOString();
      }
    }
    data.llm[key] = entry;
    await this.write();
  }

  async deleteLlm(key: string): Promise<void> {
    const data = await this.read();
    delete data.llm[key];
    await this.write();
  }

  async clear(): Promise<void> {
    this.#data = {
      version: 1,
      name: this.name,
      llm: {},
      tools: [],
    };
    await this.write();
  }

  async clearLlm(): Promise<void> {
    const data = await this.read();
    data.llm = {};
    await this.write();
  }

  async getTools(): Promise<SnapshotToolMock[]> {
    return [...(await this.read()).tools];
  }

  async setTools(tools: SnapshotToolMock[]): Promise<void> {
    const data = await this.read();
    data.tools = tools.map((tool) => ({ ...tool }));
    await this.write();
  }

  async appendTool(tool: SnapshotToolMock): Promise<void> {
    const data = await this.read();
    data.tools.push({ ...tool });
    await this.write();
  }

  async write(): Promise<void> {
    const data = await this.read();
    this.#writeChain = this.#writeChain.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      const tempFile = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await Bun.write(tempFile, stableStringify(data));
      await rename(tempFile, this.file);
    });
    await this.#writeChain;
  }
}
