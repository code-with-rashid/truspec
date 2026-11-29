import { cpSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { BehaviorFileSchema, readBehavior, recordBehavior, verifyBehavior } from "../src/behavior";
import { buildJsonSchemas } from "../src/format";
import { type MockServerHandle, startMockServer } from "../src/mock";
import { tmpWorkspace } from "./behavior-helpers";

const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
const EXAMPLES = ["blog", "petstore"] as const;

/** The mock serves each example's own spec, so a request answers exactly what the spec promises. */
const servers = new Map<string, MockServerHandle>();
beforeAll(async () => {
  for (const ex of EXAMPLES) {
    servers.set(ex, await startMockServer(readFileSync(join(repoRoot, "examples", ex, "openapi.yaml"), "utf8"), { port: 0 }));
  }
});
afterAll(async () => {
  for (const s of servers.values()) await s.close();
});

const runOpts = (ex: string, cwd: string) => ({
  cwd,
  env: "local",
  vars: { baseUrl: (servers.get(ex) as MockServerHandle).url },
  processEnv: { token: "example-token-for-the-mock" } as NodeJS.ProcessEnv,
});

/** All `*.behavior.yaml` files under a directory, relative, sorted. */
function contractFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(join(dir, r)).isDirectory()) out.push(...contractFiles(dir, r));
    else if (name.endsWith(".behavior.yaml")) out.push(r);
  }
  return out;
}

/** A scratch copy of an example, optionally without its committed contracts. */
function copyExample(ex: string, withContracts: boolean): { dir: string; cleanup: () => void } {
  const ws = tmpWorkspace();
  cpSync(join(repoRoot, "examples", ex), ws.dir, {
    recursive: true,
    filter: (src) => withContracts || !src.endsWith(".behavior.yaml"),
  });
  return ws;
}

const lf = (s: string): string => s.replace(/\r\n/g, "\n");

describe.each(EXAMPLES)("the %s example's committed contracts", (ex) => {
  it("exist, parse, and match the mock the example documents (verify exits 0)", async () => {
    const dir = join(repoRoot, "examples", ex);
    const files = contractFiles(dir);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readBehavior(join(dir, f)).ok, f).toBe(true);
    const report = await verifyBehavior(".", runOpts(ex, dir));
    expect(report.requests.flatMap((r) => r.changes)).toEqual([]);
    expect(report.exitCode).toBe(0);
    expect(report.summary.match).toBe(files.length);
  });

  it("are exactly what `scripts/record-examples.mjs` would record from scratch", async () => {
    const copy = copyExample(ex, false);
    try {
      const rec = await recordBehavior(".", { ...runOpts(ex, copy.dir), runs: 2 });
      expect(rec.ok).toBe(true);
      const committed = join(repoRoot, "examples", ex);
      expect(contractFiles(copy.dir)).toEqual(contractFiles(committed));
      for (const f of contractFiles(committed)) {
        expect(lf(readFileSync(join(copy.dir, f), "utf8")), f).toBe(lf(readFileSync(join(committed, f), "utf8")));
      }
    } finally {
      copy.cleanup();
    }
  });

  it("satisfy the schema the format is defined by", () => {
    const dir = join(repoRoot, "examples", ex);
    for (const f of contractFiles(dir)) {
      const r = readBehavior(join(dir, f));
      expect(r.ok && BehaviorFileSchema.safeParse(r.file).success, f).toBe(true);
    }
  });
});

describe("the gate bites on a copy of the blog example", () => {
  const edit = (dir: string, file: string, from: string, to: string): void => {
    const path = join(dir, file);
    const text = lf(readFileSync(path, "utf8"));
    expect(text, `${file} should contain ${from}`).toContain(from);
    writeFileSync(path, text.replace(from, to));
  };

  it("fails with field-removed when the contract promises a field the API does not return", async () => {
    const copy = copyExample("blog", true);
    try {
      edit(copy.dir, "posts/list-posts.behavior.yaml", "    $[].title: { type: string }", "    $[].slug: { type: string }\n    $[].title: { type: string }");
      const report = await verifyBehavior(".", runOpts("blog", copy.dir));
      expect(report.exitCode).toBe(1);
      expect(report.requests.flatMap((r) => r.changes).map((c) => `${c.kind}:${c.path}`)).toEqual(["field-removed:$[].slug"]);
    } finally {
      copy.cleanup();
    }
  });

  it("fails with type-changed when the contract says a field has another type", async () => {
    const copy = copyExample("blog", true);
    try {
      edit(copy.dir, "posts/get-post.behavior.yaml", "$.id: { type: integer }", "$.id: { type: string }");
      const report = await verifyBehavior(".", runOpts("blog", copy.dir));
      expect(report.exitCode).toBe(1);
      const change = report.requests.flatMap((r) => r.changes).find((c) => c.kind === "type-changed");
      expect(change).toMatchObject({ path: "$.id", was: "string", now: "integer", severity: "breaking" });
    } finally {
      copy.cleanup();
    }
  });

  it("fails with field-added when the API returns something the contract does not know", async () => {
    const copy = copyExample("blog", true);
    try {
      edit(copy.dir, "posts/get-post.behavior.yaml", "    $.title: { type: string }\n", "");
      const report = await verifyBehavior(".", runOpts("blog", copy.dir));
      expect(report.exitCode).toBe(1);
      expect(report.requests.flatMap((r) => r.changes).map((c) => c.kind)).toEqual(["field-added"]);
      // ...and `allowAdditive` is the documented way to wave an additive change through.
      expect((await verifyBehavior(".", { ...runOpts("blog", copy.dir), allowAdditive: true })).exitCode).toBe(0);
    } finally {
      copy.cleanup();
    }
  });

  it("fails when a request is added without a contract, and when a contract loses its request", async () => {
    const copy = copyExample("blog", true);
    try {
      writeFileSync(join(copy.dir, "posts/extra.tspec.yaml"), 'name: Extra\nmethod: GET\nurl: "{{baseUrl}}/posts"\n');
      rmSync(join(copy.dir, "posts/create-post.tspec.yaml"));
      const report = await verifyBehavior(".", runOpts("blog", copy.dir));
      expect(report.exitCode).toBe(1);
      expect(report.summary.unrecorded).toBe(1);
      expect(report.summary.orphaned).toBe(1);
    } finally {
      copy.cleanup();
    }
  });
});

describe("the published behavior JSON Schema", () => {
  const schema = buildJsonSchemas()["behavior.schema.json"] as {
    definitions: { TruSpecBehavior: { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean } };
  };
  const def = schema.definitions.TruSpecBehavior;

  it("is published, strict, and requires the keys every contract has", () => {
    expect(def.additionalProperties).toBe(false);
    expect(def.required).toEqual(expect.arrayContaining(["tspecBehavior", "request", "runs", "response"]));
    expect(Object.keys(def.properties)).toEqual(expect.arrayContaining(["operation", "ratified"]));
  });

  it("describes a real recorded contract, and the Zod source rejects a bad one", () => {
    const real = readBehavior(join(repoRoot, "examples", "blog", "posts", "get-post.behavior.yaml"));
    expect(real.ok).toBe(true);
    if (!real.ok) return;
    for (const key of Object.keys(real.file)) expect(Object.keys(def.properties), key).toContain(key);
    expect(BehaviorFileSchema.safeParse({ ...real.file, tspecBehavior: "2" }).success).toBe(false);
    expect(BehaviorFileSchema.safeParse({ ...real.file, surprise: 1 }).success).toBe(false);
    expect(BehaviorFileSchema.safeParse({ ...real.file, runs: 0 }).success).toBe(false);
    expect(BehaviorFileSchema.safeParse({ ...real.file, response: { ...real.file.response, kind: "xml" } }).success).toBe(false);
  });
});

describe("the contract examples in the docs", () => {
  /** The first fenced ```yaml block in a doc that starts with a `tspecBehavior` line. */
  function behaviorBlocks(file: string): string[] {
    // A Windows checkout has CRLF line endings; the fences below are matched on LF.
    const text = readFileSync(join(repoRoot, "docs", file), "utf8").replace(/\r\n/g, "\n");
    return [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1] as string).filter((b) => /^tspecBehavior:/m.test(b));
  }

  it.each(["behavior-format.md", "behavior-contract.md"])("%s only shows contracts the schema accepts", (file) => {
    const blocks = behaviorBlocks(file);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const parsed = BehaviorFileSchema.safeParse(parseYaml(block));
      expect(parsed.success, `${file}: ${parsed.success ? "" : parsed.error.message}`).toBe(true);
    }
  });
});
