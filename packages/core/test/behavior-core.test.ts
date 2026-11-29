import { describe, expect, it } from "vitest";
import {
  type BehaviorFile,
  BehaviorFileSchema,
  SecretLeakError,
  collapseTypes,
  compareBehavior,
  comparePaths,
  detectFormat,
  findSecret,
  inferRules,
  isCommittable,
  isOptional,
  isUnder,
  matchesFormat,
  observe,
  parseBody,
  redactTokens,
  serializeBehavior,
  sortRules,
  typeOfValue,
  writeBehavior,
  readBehavior,
  behaviorPathFor,
  requestPathFor,
  withRatification,
  MAX_RATIFICATIONS,
} from "../src/behavior";
import { tmpWorkspace } from "./behavior-helpers";

const contractFor = (body: unknown, extra: Partial<BehaviorFile["response"]> = {}): BehaviorFile => ({
  tspecBehavior: "1",
  request: "x.tspec.yaml",
  runs: 2,
  response: { status: 200, contentType: "application/json", kind: "json", body: inferRules(observe([body])), ...extra },
});

const respond = (body: unknown, status = 200, contentType = "application/json") => ({
  status,
  headers: { "content-type": contentType },
  bodyText: JSON.stringify(body),
});

describe("secret detection", () => {
  it.each([
    ["a JWT", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["a bearer token", "Bearer abcdefghijklmnop123456"],
    ["an AWS key", "AKIAIOSFODNN7EXAMPLE"],
    ["a GitHub token", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a Stripe key", "sk_live_abcdefghij1234567890"],
    ["an OpenAI-style key", "sk-abcdefghijklmnopqrstuvwxyz123456"],
    ["URL credentials", "https://user:hunter2@example.com/x"],
    ["a masked secret", "token=***"],
    ["a long opaque token", "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"],
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----"],
  ])("flags %s", (_n, value) => {
    expect(findSecret(value)).toBeTruthy();
    expect(isCommittable(value)).toBe(false);
  });

  it("does not flag ordinary values", () => {
    for (const v of ["Rex", "active", "2024-01-02T03:04:05Z", "550e8400-e29b-41d4-a716-446655440000", "hello world"]) {
      expect(findSecret(v)).toBeUndefined();
    }
    expect(isCommittable(42)).toBe(true);
    expect(isCommittable(null)).toBe(true);
    expect(isCommittable(true)).toBe(true);
    expect(isCommittable({})).toBe(false);
  });

  it("redacts token-shaped text without touching the rest", () => {
    const out = redactTokens("failed with Bearer abcdefghijklmnop123456 on /pets");
    expect(out).toContain("[redacted]");
    expect(out).toContain("/pets");
    expect(out).not.toContain("abcdefghijklmnop123456");
  });

  it("the error names the file and the pattern", () => {
    const e = new SecretLeakError("a.behavior.yaml", "JWT");
    expect(e.message).toContain("a.behavior.yaml");
    expect(e.message).toContain("JWT");
    expect(e.name).toBe("SecretLeakError");
  });
});

describe("format and type detection", () => {
  it("recognises format classes", () => {
    expect(detectFormat("550e8400-e29b-41d4-a716-446655440000")).toBe("uuid");
    expect(detectFormat("2024-05-01T10:20:30Z")).toBe("date-time");
    expect(detectFormat("2024-05-01")).toBe("date");
    expect(detectFormat("a@b.co")).toBe("email");
    expect(detectFormat("https://example.com/x")).toBe("uri");
    expect(detectFormat("just words")).toBeUndefined();
    expect(matchesFormat("a@b.co", "email")).toBe(true);
    expect(matchesFormat("nope", "email")).toBe(false);
    expect(matchesFormat("x", "no-such-format")).toBe(false);
  });

  it("classifies JSON types", () => {
    expect(typeOfValue(null)).toBe("null");
    expect(typeOfValue([])).toBe("array");
    expect(typeOfValue(1)).toBe("integer");
    expect(typeOfValue(1.5)).toBe("number");
    expect(typeOfValue(true)).toBe("boolean");
    expect(typeOfValue("s")).toBe("string");
    expect(typeOfValue({})).toBe("object");
  });

  it("collapses integer into number when both were seen", () => {
    expect(collapseTypes(new Set(["integer", "number"] as const))).toEqual(["number"]);
  });

  it("isUnder respects path boundaries", () => {
    expect(isUnder("$.a.b", "$.a")).toBe(true);
    expect(isUnder("$.a[].b", "$.a")).toBe(true);
    expect(isUnder("$.ab", "$.a")).toBe(false);
    expect(isUnder("$.a", "$.a")).toBe(true);
    expect(isUnder("$.b", "$.a")).toBe(false);
  });
});

describe("inference", () => {
  it("records shape, not values, by default", () => {
    const rules = inferRules(observe([{ id: 7, name: "Rex", tags: ["a"], owner: { email: "a@b.co" }, deleted: null }]));
    expect(rules.$).toEqual({ type: "object" });
    expect(rules["$.id"]).toEqual({ type: "integer" });
    expect(rules["$.name"]).toEqual({ type: "string" });
    expect(rules["$.tags[]"]).toEqual({ type: "string" });
    expect(rules["$.owner.email"]).toEqual({ type: "string", format: "email", level: "format" });
    expect(rules["$.deleted"]).toEqual({ type: "null" });
    expect(JSON.stringify(rules)).not.toContain("Rex");
  });

  it("treats a value that varies between runs as type-only, and a stable uuid as a format", () => {
    const rules = inferRules(
      observe([
        { id: "550e8400-e29b-41d4-a716-446655440000", at: "2024-01-01T00:00:00Z", n: 1 },
        { id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8", at: "2024-01-02T00:00:00Z", n: 2 },
      ]),
    );
    expect(rules["$.id"]).toMatchObject({ type: "string", format: "uuid", level: "format" });
    expect(rules["$.at"]).toMatchObject({ format: "date-time" });
    expect(rules["$.n"]).toEqual({ type: "integer" });
  });

  it("marks a key optional when a run lacks it, and unions types", () => {
    const map = observe([
      { a: 1, b: "x" },
      { a: 2, b: null },
      { a: 3.5 },
    ]);
    const rules = inferRules(map);
    expect(rules["$.a"]).toEqual({ type: "number" });
    expect(rules["$.b"]).toEqual({ type: ["null", "string"], optional: true });
    expect(isOptional(map, "$.b")).toBe(true);
    expect(isOptional(map, "$.a")).toBe(false);
    expect(isOptional(map, "$")).toBe(false);
  });

  it("is optional per array element, not per array", () => {
    const rules = inferRules(observe([{ items: [{ id: 1, extra: true }, { id: 2 }] }]));
    expect(rules["$.items[].extra"]).toMatchObject({ optional: true });
    expect(rules["$.items[].id"]).toEqual({ type: "integer" });
  });

  it("pins identical values only with strict, and never a secret-shaped one", () => {
    const warnings: string[] = [];
    const rules = inferRules(observe([{ kind: "pet", token: "ghp_abcdefghijklmnopqrstuvwxyz0123456789", n: 1 }, { kind: "pet", token: "ghp_abcdefghijklmnopqrstuvwxyz0123456789", n: 2 }]), {
      strict: true,
      warn: (m) => warnings.push(m),
    });
    expect(rules["$.kind"]).toMatchObject({ level: "exact", value: "pet" });
    expect(rules["$.token"]?.level).toBeUndefined();
    expect(rules["$.token"]?.value).toBeUndefined();
    expect(rules["$.n"]).toEqual({ type: "integer" });
    expect(warnings.join()).toContain("$.token");
  });

  it("quotes keys that are not identifiers", () => {
    const rules = inferRules(observe([{ "a-b": 1, "x y": { z: 2 } }]));
    expect(Object.keys(rules)).toContain('$["a-b"]');
    expect(Object.keys(rules)).toContain('$["x y"].z');
  });

  it("does not explode on a huge dictionary", () => {
    const big: Record<string, number> = {};
    for (let i = 0; i < 500; i++) big[`k${i}`] = i;
    const rules = inferRules(observe([{ map: big }]));
    expect(Object.keys(rules).length).toBeLessThan(10);
  });

  it("is deterministic regardless of key order", () => {
    const a = Object.keys(inferRules(observe([{ b: 1, a: { d: 1, c: 2 } }])));
    const b = Object.keys(inferRules(observe([{ a: { c: 2, d: 1 }, b: 1 }])));
    expect(a).toEqual(b);
    expect(a).toEqual(["$", "$.a", "$.a.c", "$.a.d", "$.b"]);
  });

  it("orders paths parents-first and sorts rule maps", () => {
    expect(comparePaths("$.a", "$.a.b")).toBeLessThan(0);
    expect(comparePaths("$.b", "$.a")).toBeGreaterThan(0);
    expect(Object.keys(sortRules({ "$.b": { type: "string" }, "$.a": { type: "string" }, $: { type: "object" } }))).toEqual(["$", "$.a", "$.b"]);
  });
});

describe("comparison", () => {
  const base = { id: 1, name: "Rex", owner: { email: "a@b.co" }, tags: ["x"] };
  const contract = contractFor(base);
  const kinds = (o: ReturnType<typeof respond>) => compareBehavior(contract, o).changes.map((c) => `${c.kind}:${c.path}`);

  it("matches an identical response and a same-shape response with different values", () => {
    expect(kinds(respond(base))).toEqual([]);
    expect(kinds(respond({ id: 99, name: "Max", owner: { email: "z@y.io" }, tags: ["q", "r"] }))).toEqual([]);
  });

  it("reports a removed field once, not once per descendant", () => {
    expect(kinds(respond({ id: 1, name: "Rex", tags: [] }))).toEqual(["field-removed:$.owner"]);
  });

  it("reports a type change and does not descend", () => {
    expect(kinds(respond({ ...base, owner: "bob" }))).toEqual(["type-changed:$.owner"]);
    expect(kinds(respond({ ...base, id: "1" }))).toEqual(["type-changed:$.id"]);
  });

  it("allows an integer where a number was recorded", () => {
    const c = contractFor({ price: 1.5 });
    expect(compareBehavior(c, respond({ price: 2 })).changes).toEqual([]);
  });

  it("reports an added field as additive, once for a whole new object", () => {
    const r = compareBehavior(contract, respond({ ...base, extra: { a: 1, b: 2 } }));
    expect(r.changes.map((c) => [c.kind, c.path, c.severity])).toEqual([["field-added", "$.extra", "additive"]]);
  });

  it("reports a removed key inside array elements and a new one", () => {
    const c = contractFor({ items: [{ id: 1, note: "n" }] });
    const r = compareBehavior(c, respond({ items: [{ id: 1, tag: "t" }, { id: 2, tag: "u" }] }));
    expect(r.changes.map((x) => `${x.kind}:${x.path}`).sort()).toEqual(["field-added:$.items[].tag", "field-removed:$.items[].note"]);
  });

  it("notes unverified paths under an empty array rather than calling them removed", () => {
    const c = contractFor({ items: [{ id: 1 }] });
    const r = compareBehavior(c, respond({ items: [] }));
    expect(r.changes).toEqual([]);
    expect(r.unverified).toEqual(["$.items[]", "$.items[].id"]);
  });

  it("does not report an optional field's absence", () => {
    const c = contractFor({ a: 1, b: "x" });
    c.response.body!["$.b"] = { type: "string", optional: true };
    expect(compareBehavior(c, respond({ a: 1 })).changes).toEqual([]);
  });

  it("reports a required field that is now sometimes missing", () => {
    const c = contractFor({ items: [{ id: 1, n: 1 }] });
    const r = compareBehavior(c, respond({ items: [{ id: 1, n: 1 }, { id: 2 }] }));
    expect(r.changes.map((x) => `${x.kind}:${x.path}`)).toEqual(["became-optional:$.items[].n"]);
  });

  it("checks formats and exact values", () => {
    const c = contractFor({ id: "550e8400-e29b-41d4-a716-446655440000", kind: "pet" });
    c.response.body!["$.kind"] = { type: "string", level: "exact", value: "pet" };
    expect(compareBehavior(c, respond({ id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8", kind: "pet" })).changes).toEqual([]);
    const r = compareBehavior(c, respond({ id: "not-a-uuid", kind: "dog" }));
    expect(r.changes.map((x) => x.kind).sort()).toEqual(["format-changed", "value-changed"]);
    expect(r.changes.find((x) => x.kind === "value-changed")).toMatchObject({ was: '"pet"', now: '"dog"' });
  });

  it("skips ignored paths entirely, including new children", () => {
    const c = contractFor({ meta: { a: 1 }, id: 1 });
    c.response.body!["$.meta"] = { type: "object", level: "ignore" };
    expect(compareBehavior(c, respond({ id: 1, meta: "totally different", other: 1 })).changes.map((x) => x.path)).toEqual(["$.other"]);
    expect(compareBehavior(c, respond({ id: 1 })).changes).toEqual([]);
  });

  it("reports status, content type, headers and body kind changes", () => {
    const c = contractFor({ a: 1 }, { headers: { "x-api-version": "2" } });
    const r = compareBehavior(c, { status: 500, headers: { "content-type": "text/html", "x-api-version": "3" }, bodyText: "<h1>oops</h1>" });
    expect(r.changes.map((x) => x.kind).sort()).toEqual(["body-kind-changed", "content-type-changed", "header-changed", "status-changed"]);
    expect(r.changes.every((x) => x.severity === "breaking")).toBe(true);
  });

  it("gives every change a stable id", () => {
    const a = compareBehavior(contract, respond({ id: 1, name: "Rex", tags: [] }));
    const b = compareBehavior(contract, respond({ id: 2, name: "Zed", tags: [] }));
    expect(a.changes[0]?.id).toBe(b.changes[0]?.id);
    expect(a.changes[0]?.id).toMatch(/^[0-9a-f]{8}$/);
  });

  it("detects a text body change by hash in strict mode", () => {
    const c: BehaviorFile = { tspecBehavior: "1", request: "x", runs: 1, response: { status: 200, kind: "text", bodySha256: "0".repeat(64) } };
    const r = compareBehavior(c, { status: 200, headers: {}, bodyText: "hello" });
    expect(r.changes.map((x) => x.kind)).toEqual(["body-hash-changed"]);
  });

  it("classifies bodies", () => {
    expect(parseBody({ status: 200, headers: {}, bodyText: "" }).kind).toBe("empty");
    expect(parseBody({ status: 200, headers: {}, bodyText: "x", binary: true }).kind).toBe("binary");
    expect(parseBody({ status: 200, headers: { "content-type": "application/json" }, bodyText: "{bad" }).kind).toBe("text");
    expect(parseBody({ status: 200, headers: { "content-type": "text/plain" }, bodyText: "hello" }).kind).toBe("text");
    expect(parseBody({ status: 200, headers: {}, bodyText: "[1,2]" }).kind).toBe("json");
  });
});

describe("behavior files", () => {
  it("maps request paths to behavior paths and back", () => {
    expect(behaviorPathFor("/w/pets/get.tspec.yaml")).toBe("/w/pets/get.behavior.yaml");
    expect(requestPathFor("/w/pets/get.behavior.yaml")).toBe("/w/pets/get.tspec.yaml");
    expect(behaviorPathFor("/w/odd")).toBe("/w/odd.behavior.yaml");
  });

  it("round-trips through YAML with one flow-style line per path", () => {
    const file = contractFor({ id: 1, tags: ["a"] });
    const text = serializeBehavior(file);
    expect(text).toContain("tspecBehavior:");
    expect(text).toMatch(/\$\.id: \{ type: integer \}/);
    expect(BehaviorFileSchema.parse(file)).toEqual(file);
  });

  it("writes atomically, reads back, and refuses a secret-shaped file", () => {
    const ws = tmpWorkspace();
    try {
      const path = `${ws.dir}/sub/a.behavior.yaml`;
      writeBehavior(path, contractFor({ id: 1 }));
      const back = readBehavior(path);
      expect(back.ok).toBe(true);

      const leaky = contractFor({ k: "v" });
      leaky.response.body!["$.k"] = { type: "string", level: "exact", value: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" };
      const bad = `${ws.dir}/bad.behavior.yaml`;
      expect(() => writeBehavior(bad, leaky)).toThrow(SecretLeakError);
      expect(readBehavior(bad).ok).toBe(false);
    } finally {
      ws.cleanup();
    }
  });

  it("reports unreadable, malformed and invalid files distinctly", () => {
    const ws = tmpWorkspace();
    try {
      expect(readBehavior(`${ws.dir}/missing.behavior.yaml`).ok).toBe(false);
      ws.write("a.behavior.yaml", "{: not yaml");
      const a = readBehavior(`${ws.dir}/a.behavior.yaml`);
      expect(a).toMatchObject({ ok: false });
      ws.write("b.behavior.yaml", "tspecBehavior: '9'\nrequest: x\n");
      const b = readBehavior(`${ws.dir}/b.behavior.yaml`);
      expect(b.ok === false && b.error).toContain("invalid behavior file");
    } finally {
      ws.cleanup();
    }
  });

  it("rejects unknown keys, like every other TruSpec file", () => {
    expect(BehaviorFileSchema.safeParse({ ...contractFor({ a: 1 }), surprise: true }).success).toBe(false);
  });

  it("keeps only the most recent ratifications", () => {
    let f = contractFor({ a: 1 });
    for (let i = 0; i < MAX_RATIFICATIONS + 5; i++) {
      f = withRatification(f, { id: `i${i}`, by: "me", at: "2024-01-01T00:00:00Z", reason: "r", changes: [] });
    }
    expect(f.ratified).toHaveLength(MAX_RATIFICATIONS);
    expect(f.ratified?.at(-1)?.id).toBe(`i${MAX_RATIFICATIONS + 4}`);
  });
});
