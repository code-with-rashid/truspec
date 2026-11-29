import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approveChanges,
  behaviorStatus,
  formatApproveText,
  formatRecordText,
  formatStatusText,
  formatVerify,
  formatVerifyMarkdown,
  formatVerifyText,
  readBehavior,
  recordBehavior,
  resolveApprover,
  verifyBehavior,
  verifyToJunit,
  verifyToSarif,
  REPORT_MARKER,
} from "../src/behavior";
import { fakeApi, requestYaml, tmpWorkspace } from "./behavior-helpers";

let ws: ReturnType<typeof tmpWorkspace>;
beforeEach(() => {
  ws = tmpWorkspace();
});
afterEach(() => ws.cleanup());

const pet = { id: "550e8400-e29b-41d4-a716-446655440000", name: "Rex", age: 3, owner: { email: "a@b.co" }, tags: ["good"] };

function setup(routes: Parameters<typeof fakeApi>[0] = { "/pets/1": { body: pet } }) {
  ws.write("pets/get-pet.tspec.yaml", requestYaml("Get pet", "/pets/1"));
  const fetch = fakeApi(routes);
  const opts = { cwd: ws.dir, fetch, processEnv: {} as NodeJS.ProcessEnv };
  return { fetch, opts };
}

describe("record", () => {
  it("records a contract from two runs and never stores values", async () => {
    const { opts, fetch } = setup();
    const r = await recordBehavior("pets", { ...opts, runs: 2 });
    expect(r.ok).toBe(true);
    expect(r.recorded).toHaveLength(1);
    expect(fetch.calls).toHaveLength(2);
    const text = readFileSync(join(ws.dir, "pets/get-pet.behavior.yaml"), "utf8");
    expect(text).toContain("$.owner.email: { type: string, format: email, level: format }");
    expect(text).not.toContain("Rex");
    expect(text).not.toContain("a@b.co");
    expect(r.recorded[0]).toMatchObject({ request: "pets/get-pet.tspec.yaml", status: 200, kind: "json" });
  });

  it("does not overwrite an existing contract without --force and a reason", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    const again = await recordBehavior("pets", opts);
    expect(again.skipped).toHaveLength(1);
    expect(again.recorded).toHaveLength(0);
    await expect(recordBehavior("pets", { ...opts, force: true })).rejects.toThrow(/reason/);
    const forced = await recordBehavior("pets", { ...opts, force: true, reason: "API v2 launch", by: "Dana" });
    expect(forced.recorded[0]?.replaced).toBe(true);
    const back = readBehavior(join(ws.dir, "pets/get-pet.behavior.yaml"));
    expect(back.ok && back.file.ratified?.[0]).toMatchObject({ id: "re-record", by: "Dana", reason: "API v2 launch" });
  });

  it("keeps a human's ignore switch when re-recording", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    const path = join(ws.dir, "pets/get-pet.behavior.yaml");
    writeFileSync(path, readFileSync(path, "utf8").replace("$.age: { type: integer }", "$.age: { type: integer, level: ignore }"));
    await recordBehavior("pets", { ...opts, force: true, reason: "refresh" });
    expect(readFileSync(path, "utf8")).toContain("$.age: { type: integer, level: ignore }");
  });

  it("refuses to record when the status flips between runs", async () => {
    let n = 0;
    const { opts } = setup({ "/pets/1": () => (n++ % 2 === 0 ? { body: pet } : { status: 500, body: { error: "x" } }) });
    const r = await recordBehavior("pets", { ...opts, runs: 2 });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.error).toContain("unstable status");
    expect(existsSync(join(ws.dir, "pets/get-pet.behavior.yaml"))).toBe(false);
  });

  it("refuses when the body kind flips between runs", async () => {
    let n = 0;
    const { opts } = setup({ "/pets/1": () => (n++ % 2 === 0 ? { body: pet } : { text: "plain" }) });
    const r = await recordBehavior("pets", { ...opts, runs: 2 });
    expect(r.errors[0]?.error).toContain("unstable body kind");
  });

  it("warns when it records an error response", async () => {
    const { opts } = setup({ "/pets/1": { status: 404, body: { error: "gone" } } });
    const r = await recordBehavior("pets", opts);
    expect(r.recorded).toHaveLength(1);
    expect(r.warnings.join()).toContain("HTTP 404");
  });

  it("reports an unreachable API as an error, not a contract", async () => {
    ws.write("pets/get-pet.tspec.yaml", requestYaml("Get pet", "/pets/1"));
    const fetch = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof globalThis.fetch;
    const r = await recordBehavior("pets", { cwd: ws.dir, fetch, processEnv: {} });
    expect(r.ok).toBe(false);
    expect(r.errors).toHaveLength(1);
    expect(existsSync(join(ws.dir, "pets/get-pet.behavior.yaml"))).toBe(false);
  });

  it("reports a request that cannot be resolved (unset variable)", async () => {
    ws.write("a.tspec.yaml", 'name: A\nmethod: GET\nurl: "{{baseUrl}}/x"\n');
    const r = await recordBehavior(".", { cwd: ws.dir, fetch: fakeApi({}), processEnv: {} });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.error).toMatch(/baseUrl|unresolved|Unresolved/i);
  });

  it("reports files that do not parse", async () => {
    ws.write("bad.tspec.yaml", "nme: oops\n");
    const r = await recordBehavior(".", { cwd: ws.dir, fetch: fakeApi({}), processEnv: {} });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.request).toBe("bad.tspec.yaml");
  });

  it("pins stable values with --strict, pins headers, and hashes text bodies", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    ws.write("t.tspec.yaml", requestYaml("T", "/t"));
    const fetch = fakeApi({ "/a": { body: { kind: "pet", n: 1 }, headers: { "x-api-version": "2" } }, "/t": { text: "hello" } });
    const r = await recordBehavior(".", { cwd: ws.dir, fetch, processEnv: {}, strict: true, headers: ["X-Api-Version", "x-missing"] });
    expect(r.ok).toBe(true);
    const a = readFileSync(join(ws.dir, "a.behavior.yaml"), "utf8");
    expect(a).toContain("$.kind: { type: string, level: exact, value: pet }");
    expect(a).toContain("x-api-version");
    expect(r.warnings.join()).toContain("x-missing");
    expect(readFileSync(join(ws.dir, "t.behavior.yaml"), "utf8")).toContain("bodySha256");
  });

  it("does not pin a secret-looking header", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    const fetch = fakeApi({ "/a": { body: { n: 1 }, headers: { "x-token": "ghp_abcdefghijklmnopqrstuvwxyz0123456789" } } });
    const r = await recordBehavior(".", { cwd: ws.dir, fetch, processEnv: {}, headers: ["x-token"] });
    expect(r.warnings.join()).toContain("looks like a secret");
    expect(readFileSync(join(ws.dir, "a.behavior.yaml"), "utf8")).not.toContain("ghp_");
  });

  it("records an empty body and a content-type that varies is not pinned", async () => {
    ws.write("e.tspec.yaml", requestYaml("E", "/e"));
    let n = 0;
    const fetch = fakeApi({ "/e": () => ({ status: 204, headers: { "content-type": n++ % 2 ? "text/a" : "text/b" } }) });
    const r = await recordBehavior(".", { cwd: ws.dir, fetch, processEnv: {} });
    expect(r.recorded[0]).toMatchObject({ status: 204, kind: "empty" });
    expect(r.warnings.join()).toContain("content type differed");
  });

  it("records the linked OpenAPI operation", async () => {
    ws.write("a.tspec.yaml", `${requestYaml("A", "/a")}spec:\n  operation: "GET /a"\n`);
    await recordBehavior(".", { cwd: ws.dir, fetch: fakeApi({ "/a": { body: { n: 1 } } }), processEnv: {} });
    expect(readFileSync(join(ws.dir, "a.behavior.yaml"), "utf8")).toContain("operation: GET /a");
  });

  it("refuses to write a contract containing something secret-shaped", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    // A secret echoed as an object *key* is the one place values can leak without --strict.
    const fetch = fakeApi({ "/a": { body: { "ghp_abcdefghijklmnopqrstuvwxyz0123456789": 1 } } });
    const r = await recordBehavior(".", { cwd: ws.dir, fetch, processEnv: {} });
    expect(r.ok).toBe(false);
    expect(r.errors[0]?.error).toContain("refusing to write");
    expect(existsSync(join(ws.dir, "a.behavior.yaml"))).toBe(false);
  });
});

describe("verify", () => {
  it("passes when behavior is unchanged, even though values differ", async () => {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    fetch.set("/pets/1", { body: { ...pet, id: "6ba7b810-9dad-11d1-80b4-00c04fd430c8", name: "Max", age: 9 } });
    const v = await verifyBehavior("pets", opts);
    expect(v.exitCode).toBe(0);
    expect(v.ok).toBe(true);
    expect(v.summary).toMatchObject({ requests: 1, match: 1, changes: 0 });
  });

  it("fails with exit 1 and a stable id when a field is removed", async () => {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    const { owner: _o, ...rest } = pet;
    fetch.set("/pets/1", { body: rest });
    const v = await verifyBehavior("pets", opts);
    expect(v.exitCode).toBe(1);
    expect(v.requests[0]?.changes[0]).toMatchObject({ kind: "field-removed", path: "$.owner", severity: "breaking" });
    const again = await verifyBehavior("pets", opts);
    expect(again.requests[0]?.changes[0]?.id).toBe(v.requests[0]?.changes[0]?.id);
  });

  it("--allow-additive reports a new field without failing", async () => {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    fetch.set("/pets/1", { body: { ...pet, nickname: "R" } });
    const strict = await verifyBehavior("pets", opts);
    expect(strict.exitCode).toBe(1);
    const lenient = await verifyBehavior("pets", { ...opts, allowAdditive: true });
    expect(lenient.exitCode).toBe(0);
    expect(lenient.requests[0]?.changes[0]).toMatchObject({ kind: "field-added", waived: true });
  });

  it("flags a request with no contract, and --allow-unrecorded waives it", async () => {
    const { opts } = setup();
    const v = await verifyBehavior("pets", opts);
    expect(v.exitCode).toBe(1);
    expect(v.requests[0]?.status).toBe("unrecorded");
    const waived = await verifyBehavior("pets", { ...opts, allowUnrecorded: true });
    expect(waived.exitCode).toBe(0);
  });

  it("flags an orphaned contract whose request was deleted", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    ws.write("pets/gone.tspec.yaml", requestYaml("Gone", "/gone"));
    await recordBehavior("pets", { ...opts, fetch: fakeApi({ "/gone": { body: { a: 1 } }, "/pets/1": { body: pet } }) });
    const { rmSync } = await import("node:fs");
    rmSync(join(ws.dir, "pets/gone.tspec.yaml"));
    const v = await verifyBehavior("pets", opts);
    expect(v.exitCode).toBe(1);
    expect(v.orphaned).toHaveLength(1);
    expect(v.orphaned[0]?.behaviorFile).toBe("pets/gone.behavior.yaml");
  });

  it("exits 2, not 1, when the API cannot be reached", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof globalThis.fetch;
    const v = await verifyBehavior("pets", { ...opts, fetch: down });
    expect(v.exitCode).toBe(2);
    expect(v.requests[0]?.status).toBe("error");
  });

  it("exits 1 when a request's own assertion fails, even if the shape matches", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a", "assertions:\n  - { type: status, equals: 201 }\n"));
    const fetch = fakeApi({ "/a": { body: { n: 1 } } });
    const opts = { cwd: ws.dir, fetch, processEnv: {} as NodeJS.ProcessEnv };
    await recordBehavior(".", opts);
    const v = await verifyBehavior(".", opts);
    expect(v.exitCode).toBe(1);
    expect(v.summary.assertionsFailed).toBe(1);
  });

  it("exits 2 for a contract file that is itself invalid", async () => {
    const { opts } = setup();
    ws.write("pets/get-pet.behavior.yaml", "tspecBehavior: '1'\nrequest: x\nbogus: true\n");
    const v = await verifyBehavior("pets", opts);
    expect(v.exitCode).toBe(2);
    expect(v.requests[0]?.error).toContain("invalid behavior file");
  });

  it("reports status, content-type and body-kind changes for an error page", async () => {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    fetch.set("/pets/1", { status: 502, text: "bad gateway" });
    const v = await verifyBehavior("pets", opts);
    expect(v.requests[0]?.changes.map((c) => c.kind).sort()).toEqual(["body-kind-changed", "content-type-changed", "status-changed"]);
  });

  it("verifies a single file", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    const v = await verifyBehavior("pets/get-pet.tspec.yaml", opts);
    expect(v.exitCode).toBe(0);
  });
});

describe("approve", () => {
  async function changed() {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    const { owner: _o, ...rest } = pet;
    fetch.set("/pets/1", { body: { ...rest, nickname: "R", age: "three" } });
    const v = await verifyBehavior("pets", opts);
    return { opts, fetch, v };
  }

  it("requires a reason and a selection — there is no approve-everything switch", async () => {
    const { opts } = await changed();
    await expect(approveChanges("pets", { ...opts, reason: "", requests: ["pets/get-pet.tspec.yaml"] })).rejects.toThrow(/reason/);
    await expect(approveChanges("pets", { ...opts, reason: "intended" })).rejects.toThrow(/--id|--request/);
  });

  it("ratifies one change by id and leaves the others failing", async () => {
    const { opts, v } = await changed();
    const removed = v.requests[0]?.changes.find((c) => c.kind === "field-removed");
    const r = await approveChanges("pets", { ...opts, ids: [removed?.id as string], reason: "owner moved to /owners", by: "Dana" });
    expect(r.ok).toBe(true);
    expect(r.approved[0]?.changes).toHaveLength(1);
    const after = await verifyBehavior("pets", opts);
    expect(after.requests[0]?.changes.map((c) => c.kind).sort()).toEqual(["field-added", "type-changed"]);
    const file = readBehavior(join(ws.dir, "pets/get-pet.behavior.yaml"));
    expect(file.ok && file.file.ratified?.at(-1)).toMatchObject({ by: "Dana", reason: "owner moved to /owners" });
  });

  it("ratifies a whole request and then verifies clean", async () => {
    const { opts } = await changed();
    const r = await approveChanges("pets", { ...opts, requests: ["pets/get-pet.tspec.yaml"], reason: "v2 response", by: "Dana" });
    expect(r.approved).toHaveLength(1);
    expect((await verifyBehavior("pets", opts)).exitCode).toBe(0);
  });

  it("reports ids it cannot find", async () => {
    const { opts } = await changed();
    const r = await approveChanges("pets", { ...opts, ids: ["deadbeef"], requests: ["nope.tspec.yaml"], reason: "because" });
    expect(r.ok).toBe(false);
    expect(r.notFound).toEqual(["deadbeef", "nope.tspec.yaml"]);
    expect(formatApproveText(r)).toContain("not found");
  });

  it("records a new contract when an unrecorded request is approved", async () => {
    const { opts } = setup();
    const r = await approveChanges("pets", { ...opts, requests: ["get-pet.tspec.yaml"], reason: "new endpoint", by: "Dana" });
    expect(r.approved).toHaveLength(1);
    expect((await verifyBehavior("pets", opts)).exitCode).toBe(0);
    const file = readBehavior(join(ws.dir, "pets/get-pet.behavior.yaml"));
    expect(file.ok && file.file.ratified?.[0]?.changes).toEqual(["recorded a new contract"]);
  });

  it("deletes an orphaned contract when it is approved", async () => {
    const { opts } = setup();
    ws.write("pets/old.behavior.yaml", "tspecBehavior: '1'\nrequest: old.tspec.yaml\nruns: 1\nresponse:\n  status: 200\n  kind: empty\n");
    const v = await verifyBehavior("pets", { ...opts, allowUnrecorded: true });
    const id = v.orphaned[0]?.change.id as string;
    const r = await approveChanges("pets", { ...opts, ids: [id], reason: "endpoint retired" });
    expect(r.deleted).toEqual(["pets/old.behavior.yaml"]);
    expect(existsSync(join(ws.dir, "pets/old.behavior.yaml"))).toBe(false);
  });

  it("ratifies status, content-type, header, and body-kind changes", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    const fetch = fakeApi({ "/a": { body: { n: 1 }, headers: { "x-v": "1" } } });
    const opts = { cwd: ws.dir, fetch, processEnv: {} as NodeJS.ProcessEnv };
    await recordBehavior(".", { ...opts, headers: ["x-v"] });
    fetch.set("/a", { status: 201, text: "created", headers: { "x-v": "2" } });
    await approveChanges(".", { ...opts, requests: ["a.tspec.yaml"], reason: "now text" });
    const file = readBehavior(join(ws.dir, "a.behavior.yaml"));
    expect(file.ok && file.file.response).toMatchObject({ status: 201, kind: "text", contentType: "text/plain" });
  });

  it("re-pins an exact value at its new value when that change is ratified", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    const fetch = fakeApi({ "/a": { body: { kind: "pet", n: 1 } } });
    const opts = { cwd: ws.dir, fetch, processEnv: {} as NodeJS.ProcessEnv };
    await recordBehavior(".", { ...opts, strict: true });
    fetch.set("/a", { body: { kind: "dog", n: 1 } });
    const v = await verifyBehavior(".", opts);
    expect(v.requests[0]?.changes[0]).toMatchObject({ kind: "value-changed", was: '"pet"', now: '"dog"' });
    await approveChanges(".", { ...opts, ids: [v.requests[0]?.changes[0]?.id as string], reason: "renamed" });
    expect(readFileSync(join(ws.dir, "a.behavior.yaml"), "utf8")).toContain("value: dog");
    expect((await verifyBehavior(".", opts)).exitCode).toBe(0);
  });

  it("resolves the approver from an explicit name, the environment, or git/OS", () => {
    expect(resolveApprover(ws.dir, {}, "  Dana ")).toBe("Dana");
    expect(resolveApprover(ws.dir, { TRUSPEC_APPROVER: "Lee" })).toBe("Lee");
    expect(resolveApprover(ws.dir, {}).length).toBeGreaterThan(0);
  });
});

describe("status and reports", () => {
  it("lists what is under contract without sending any request", async () => {
    const { opts, fetch } = setup();
    ws.write("pets/other.tspec.yaml", requestYaml("Other", "/other"));
    await recordBehavior("pets/get-pet.tspec.yaml", opts);
    const before = fetch.calls.length;
    const s = behaviorStatus("pets", { cwd: ws.dir });
    expect(fetch.calls.length).toBe(before);
    expect(s).toMatchObject({ requests: 2, withContract: 1, withoutContract: 1, coverage: 50 });
    expect(s.unrecorded).toEqual(["pets/other.tspec.yaml"]);
    expect(formatStatusText(s)).toContain("1 of 2 requests under contract (50%)");
    expect(() => behaviorStatus("nope", { cwd: ws.dir })).toThrow(/not found/i);
  });

  it("status flags an invalid contract and an orphan", () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    ws.write("a.behavior.yaml", "nope: 1\n");
    ws.write("z.behavior.yaml", "x: 1\n");
    const s = behaviorStatus(".", { cwd: ws.dir });
    expect(s.contracts[0]?.invalid).toBeTruthy();
    expect(s.orphaned).toEqual(["z.behavior.yaml"]);
    expect(formatStatusText(s)).toContain("INVALID");
  });

  it("renders every format from one report", async () => {
    const { opts, fetch } = setup();
    await recordBehavior("pets", opts);
    const { owner: _o, ...rest } = pet;
    fetch.set("/pets/1", { body: { ...rest, extra: 1 } });
    const v = await verifyBehavior("pets", opts);

    const text = formatVerifyText(v);
    expect(text).toContain("✗ changed");
    expect(text).toContain("Behavior needs ratification");

    const md = formatVerifyMarkdown(v);
    expect(md.startsWith(REPORT_MARKER)).toBe(true);
    expect(md).toContain("| breaking | field-removed | `$.owner`");
    expect(md).toContain("truspec approve");

    const junit = verifyToJunit(v);
    expect(junit).toContain('failures="1"');
    expect(junit).toContain("<failure");

    const sarif = JSON.parse(verifyToSarif(v, "9.9.9"));
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].tool.driver.version).toBe("9.9.9");
    expect(sarif.runs[0].results.length).toBe(2);
    expect(sarif.runs[0].results[0].partialFingerprints["truspecChangeId/v1"]).toMatch(/^[0-9a-f]{8}$/);
    expect(sarif.runs[0].results.map((r: { level: string }) => r.level).sort()).toEqual(["error", "warning"]);

    expect(JSON.parse(formatVerify(v, "json")).exitCode).toBe(1);
    expect(formatVerify(v, "text")).toBe(text);
  });

  it("renders the clean, error and record reports", async () => {
    const { opts } = setup();
    const rec = await recordBehavior("pets", opts);
    expect(formatRecordText(rec)).toContain("Recorded 1 contract");
    const ok = await verifyBehavior("pets", opts);
    expect(formatVerifyText(ok)).toContain("Behavior matches the contract");
    expect(formatVerifyMarkdown(ok)).toContain("no behavior changes");
    expect(verifyToJunit(ok)).toContain('failures="0"');

    const down = (async () => {
      throw new Error("connect ECONNREFUSED Bearer abcdefghijklmnop123456");
    }) as unknown as typeof globalThis.fetch;
    const bad = await verifyBehavior("pets", { ...opts, fetch: down });
    expect(formatVerifyText(bad)).toContain("Could not verify");
    const md = formatVerifyMarkdown(bad);
    expect(md).toContain("could not verify");
    expect(md).not.toContain("abcdefghijklmnop123456");
    expect(verifyToJunit(bad)).toContain("<error");
    expect(JSON.parse(verifyToSarif(bad)).runs[0].results[0].ruleId).toBe("tspec/error");
  });

  it("renders unrecorded and orphaned items in every format", async () => {
    const { opts } = setup();
    ws.write("pets/old.behavior.yaml", "x: 1\n");
    const v = await verifyBehavior("pets", opts);
    expect(formatVerifyText(v)).toContain("orphaned");
    expect(formatVerifyMarkdown(v)).toContain("Orphaned");
    expect(verifyToJunit(v)).toContain("orphaned contract");
    expect(JSON.parse(verifyToSarif(v)).runs[0].results.some((r: { ruleId: string }) => r.ruleId === "tspec/orphaned")).toBe(true);
  });

  it("lists infrastructure errors in the PR comment even when other requests changed", async () => {
    ws.write("a.tspec.yaml", requestYaml("A", "/a"));
    ws.write("b.tspec.yaml", requestYaml("B", "/b"));
    const api = fakeApi({ "/a": { body: { n: 1 } }, "/b": { body: { n: 1 } } });
    const opts = { cwd: ws.dir, processEnv: {} as NodeJS.ProcessEnv };
    await recordBehavior(".", { ...opts, fetch: api });
    api.set("/a", { body: { n: "x" } });
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/b")) throw new Error("connect ECONNRESET");
      return api(input, init);
    }) as typeof globalThis.fetch;
    const v = await verifyBehavior(".", { ...opts, fetch: flaky });
    expect(v.exitCode).toBe(1);
    const md = formatVerifyMarkdown(v);
    expect(md).toContain("`a.tspec.yaml`");
    expect(md).toContain("could not be verified");
    expect(md).toContain("`b.tspec.yaml`");
  });

  it("never reports success when the named request has nothing to ratify", async () => {
    const { opts } = setup();
    await recordBehavior("pets", opts);
    const clean = await approveChanges("pets", { ...opts, requests: ["get-pet.tspec.yaml"], reason: "just in case" });
    expect(clean.ok).toBe(false);
    expect(clean.approved).toHaveLength(0);
    expect(clean.errors[0]?.error).toContain("nothing to ratify");

    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof globalThis.fetch;
    const broken = await approveChanges("pets", { ...opts, fetch: down, requests: ["get-pet.tspec.yaml"], reason: "just in case" });
    expect(broken.ok).toBe(false);
    expect(broken.errors[0]?.error).toContain("ECONNREFUSED");
  });
});
