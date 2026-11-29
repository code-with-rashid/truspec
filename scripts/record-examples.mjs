#!/usr/bin/env node
// Records the behavior contracts committed next to the example collections.
//
// It starts the in-process mock for each example's openapi.yaml on a free port, points the
// collection's `baseUrl` at it, and records two runs per request. The mock is deterministic, so
// recording from scratch must reproduce the committed files byte for byte; `behavior-examples.test.ts`
// checks that. Plain runs skip requests that already have a contract; `--force` re-baselines them and
// appends a ratification entry to each file (so it is not byte-stable — delete the files first for that).
//
//   pnpm build && node scripts/record-examples.mjs            # record any request without a contract
//   pnpm build && node scripts/record-examples.mjs --force    # re-baseline every example contract
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const core = (p) => import(pathToFileURL(join(root, "packages/core/dist", p)).href);

let behavior;
let mock;
try {
  behavior = await core("behavior/index.js");
  mock = await core("mock/index.js");
} catch {
  console.error("core dist not found — run `pnpm build` first.");
  process.exit(1);
}

const force = process.argv.includes("--force");
const examples = ["examples/blog", "examples/petstore"];
let failed = false;

for (const dir of examples) {
  const spec = readFileSync(join(root, dir, "openapi.yaml"), "utf8");
  const server = await mock.startMockServer(spec, { port: 0 });
  try {
    const report = await behavior.recordBehavior(dir, {
      cwd: root,
      env: "local",
      vars: { baseUrl: server.url },
      // The petstore environment declares a `token` secret; any value will do for the mock.
      processEnv: { token: "example-token-for-the-mock" },
      runs: 2,
      ...(force ? { force: true, reason: "re-recorded by scripts/record-examples.mjs", by: "scripts/record-examples.mjs" } : {}),
    });
    process.stdout.write(`\n${dir}\n${behavior.formatRecordText(report)}`);
    if (!report.ok) failed = true;
  } finally {
    await server.close();
  }
}
process.exit(failed ? 1 : 0);
