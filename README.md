# mastra-snapshot

Disk-backed snapshots for Mastra agent tests.

`mastra-snapshot` lets tests run existing Mastra agents without editing production agent or tool definitions. It injects response-cache and tool-mock behavior at test execution time, records real LLM/tool behavior to JSON snapshots, and replays those snapshots on later runs.

Snapshots are written to `__mastra_snapshots__/<suite>.json` by default and are intended to be checked into Git.

## Install

```sh
bun add -d mastra-snapshot
```

`mastra-snapshot` is intended for Bun-based test suites.
This package expects Mastra response caching support from `@mastra/core@1.33.0` or newer.

## Basic Usage

```ts
import { test, expect } from "bun:test";
import { createMastraSnapshotSuite } from "mastra-snapshot";
import { weatherAgent } from "../src/mastra/agents/weather-agent";

const snapshots = createMastraSnapshotSuite("weather-agent");

test("answers with snapshotted agent behavior", async () => {
  const result = await snapshots.generate(weatherAgent, "Should I bring a jacket to Denver?");

  expect(result.text).toContain("jacket");
});
```

The default mode is `replay`. Missing LLM or tool snapshots fail the test before calling the live dependency.

Record snapshots explicitly:

```sh
MASTRA_SNAPSHOT_MODE=record bun test
```

Update snapshots explicitly:

```sh
MASTRA_SNAPSHOT_MODE=update bun test
```

## Lower-Level Usage

If you need to call `agent.generate()` yourself, ask the suite for execution options:

```ts
const snapshots = createMastraSnapshotSuite("support-agent");

await agent.generate(messages, await snapshots.executionOptions(agent, {
  requestContext,
}));
```

The helper preserves the agent's configured input processors, appends the snapshot response cache processor, and composes Mastra tool hooks for snapshot replay/recording.

## Modes

- `replay`: read snapshots only; fail on missing LLM/tool snapshots.
- `record`: replay existing snapshots and record missing live LLM/tool calls.
- `update`: ignore existing snapshots and overwrite with live LLM/tool calls.
- `passthrough`: run live without reading or writing snapshots.

Mode resolution order:

1. `createMastraSnapshotSuite(name, { mode })`
2. `MASTRA_SNAPSHOT_MODE`
3. `MASTRA_UPDATE_SNAPSHOTS`
4. `MASTRA_RECORD_SNAPSHOTS`
5. `replay`

## Direct ResponseCache Backend

`SnapshotServerCache` is exported for advanced cases where you want to configure Mastra's `ResponseCache` yourself:

```ts
import { ResponseCache } from "@mastra/core/processors";
import { createMastraSnapshotSuite } from "mastra-snapshot";

const snapshots = createMastraSnapshotSuite("agent");

const processor = new ResponseCache({
  cache: snapshots.responseCacheBackend(),
  ttl: 0,
});
```

For strict test replay, prefer `suite.generate()`, `suite.stream()`, or `suite.executionOptions()`. Mastra's stock `ResponseCache` intentionally treats backend read errors as cache misses, so direct `ResponseCache` use cannot fail before a live model call on missing snapshots.

## Reports

After a run, inspect snapshot usage:

```ts
const report = snapshots.report();

console.log(report.llm.hits);
console.log(report.served);
console.log(report.unconsumed);
console.log(report.liveCalls);
```

Tool snapshot behavior matches Mastra's experiment mock semantics: ordered consumption, strict or ignore-args matching, exhausted/mismatch failures, and manual `afterToolCall` invocation for served mocks.

## Mastra Evals

Use `suite.runEvals()` to run Mastra agent evals with snapshot injection at test time:

```ts
import { createMastraSnapshotSuite } from "mastra-snapshot";

const snapshots = createMastraSnapshotSuite("support-agent-evals");

const result = await snapshots.runEvals({
  target: supportAgent,
  data: [
    { input: "Where is my order?", groundTruth: "order status" },
  ],
  scorers: [accuracyScorer],
});
```

`suite.runEvals()` delegates to Mastra's `runEvals()` and wraps the target agent with a test-time proxy. Production agent and tool definitions are not changed. The adapter defaults `concurrency` to `1` so ordered tool snapshots are deterministic; pass `concurrency` explicitly only when the suite's snapshots are safe to consume in parallel.

You can also use the standalone adapter:

```ts
import { runSnapshotEvals } from "mastra-snapshot";

await runSnapshotEvals(snapshots, {
  target: supportAgent,
  data,
  scorers,
});
```

Helpers are exported for Mastra's native eval and dataset tool mock shape:

```ts
import {
  collectSnapshotToolMocks,
  fromMastraToolMocks,
  toMastraToolMocks,
} from "mastra-snapshot";
```

Dataset `runExperiment()` / `Dataset.startExperiment()` compatibility is currently limited to those native `toolMocks` helpers. Mastra's dataset experiment API does not expose per-run `inputProcessors`, so strict LLM snapshot injection is supported through `runEvals()` and direct `suite.generate()` / `suite.stream()` first.
