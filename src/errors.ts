import type { ToolMockFailureCode } from "@mastra/core/datasets";

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

export class SnapshotModeError extends SnapshotError {
  constructor(mode: string) {
    super(`Unsupported Mastra snapshot mode: ${mode}`);
    this.name = "SnapshotModeError";
  }
}

export class SnapshotMissingError extends SnapshotError {
  constructor(kind: "llm" | "tool", key: string) {
    super(`Missing ${kind} snapshot for ${key}. Re-run with MASTRA_SNAPSHOT_MODE=record or update to capture it.`);
    this.name = "SnapshotMissingError";
  }
}

export class SnapshotToolMockError extends SnapshotError {
  readonly code: ToolMockFailureCode;
  readonly toolName: string;
  readonly args: unknown;

  constructor(code: ToolMockFailureCode, toolName: string, args: unknown) {
    super(`Mocked tool "${toolName}" was called with arguments that did not match an available mock (${code}).`);
    this.name = "SnapshotToolMockError";
    this.code = code;
    this.toolName = toolName;
    this.args = args;
  }
}
