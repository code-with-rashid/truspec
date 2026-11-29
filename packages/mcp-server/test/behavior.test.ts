import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, connect, fakeApi, requestYaml, tmpWorkspace } from "./helpers";

let ws: ReturnType<typeof tmpWorkspace>;
beforeEach(() => {
  ws = tmpWorkspace();
});
afterEach(() => ws.cleanup());

const pet = { id: 1, name: "Rex", owner: { email: "a@b.co" } };

function setup() {
  ws.write("pets/get-pet.tspec.yaml", requestYaml("Get pet", "/pets/1"));
  return { fetch: fakeApi({ "/pets/1": { body: pet } }) };
}

describe("the behavior tools", () => {
  it("registers record, verify, diff and status — and nothing that can approve", async () => {
    const client = await connect({ cwd: ws.dir });
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["truspec_record", "truspec_verify", "truspec_diff", "truspec_status"]) expect(names).toContain(n);
    // The author of a change must never be its judge: ratification is not reachable over MCP.
    expect(names.filter((n) => /approve|ratify|accept|force|baseline|update_contract/i.test(n))).toEqual([]);
    expect(names).toHaveLength(27);
    // Nor can a tool argument smuggle it in: the record schema has no force / reason / by.
    const record = tools.find((t) => t.name === "truspec_record");
    expect(Object.keys((record?.inputSchema as { properties: object }).properties).sort()).toEqual([
      "dir",
      "env",
      "headers",
      "runs",
      "strict",
    ]);
    await client.close();
  });

  it("records, then verifies a clean match, then reports a change as a diff", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch });

    const rec = await call(client, "truspec_record", { dir: "pets" });
    expect(rec.json.ok).toBe(true);
    expect(rec.json.recorded).toHaveLength(1);
    expect(existsSync(join(ws.dir, "pets/get-pet.behavior.yaml"))).toBe(true);
    expect(readFileSync(join(ws.dir, "pets/get-pet.behavior.yaml"), "utf8")).not.toContain("Rex");

    const ok = await call(client, "truspec_verify", { dir: "pets" });
    expect(ok.json).toMatchObject({ exitCode: 0, ok: true });

    fetch.set("/pets/1", { body: { id: 1, name: "Rex" } });
    const bad = await call(client, "truspec_verify", { dir: "pets" });
    expect(bad.json.exitCode).toBe(1);
    expect(bad.json.requests[0].changes[0]).toMatchObject({ kind: "field-removed", path: "$.owner" });

    const diff = await call(client, "truspec_diff", { dir: "pets" });
    expect(diff.raw.isError).toBeFalsy();
    expect(diff.text).toContain("<!-- truspec-behavior-report -->");
    expect(diff.text).toContain("field-removed");

    const asJson = await call(client, "truspec_diff", { dir: "pets", format: "json" });
    expect(asJson.json.exitCode).toBe(1);
    await client.close();
  });

  it("never overwrites an existing contract", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch });
    await call(client, "truspec_record", { dir: "pets" });
    fetch.set("/pets/1", { body: { totally: "different" } });
    const again = await call(client, "truspec_record", { dir: "pets" });
    expect(again.json.recorded).toHaveLength(0);
    expect(again.json.skipped).toHaveLength(1);
    expect(readFileSync(join(ws.dir, "pets/get-pet.behavior.yaml"), "utf8")).toContain("$.owner");
    await client.close();
  });

  it("flags an unrecorded request, and allowUnrecorded waives it", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch });
    expect((await call(client, "truspec_verify", { dir: "pets" })).json).toMatchObject({ exitCode: 1 });
    expect((await call(client, "truspec_verify", { dir: "pets", allowUnrecorded: true })).json).toMatchObject({ exitCode: 0 });
    await client.close();
  });

  it("allowAdditive reports a new field without failing", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch });
    await call(client, "truspec_record", { dir: "pets" });
    fetch.set("/pets/1", { body: { ...pet, nickname: "R" } });
    expect((await call(client, "truspec_verify", { dir: "pets" })).json.exitCode).toBe(1);
    expect((await call(client, "truspec_verify", { dir: "pets", allowAdditive: true })).json.exitCode).toBe(0);
    await client.close();
  });

  it("reports an unreachable API as exit code 2, with token-shaped text redacted", async () => {
    setup();
    const down = (async () => {
      throw new Error("connect ECONNREFUSED Bearer abcdefghijklmnop123456");
    }) as unknown as typeof globalThis.fetch;
    const client = await connect({ cwd: ws.dir, fetch: down });
    const v = await call(client, "truspec_verify", { dir: "pets" });
    expect(v.json.exitCode).toBe(2);
    expect(v.text).not.toContain("abcdefghijklmnop123456");
    await client.close();
  });

  it("refuses a directory outside the workspace, and one that does not exist", async () => {
    setup();
    const client = await connect({ cwd: ws.dir });
    for (const name of ["truspec_record", "truspec_verify", "truspec_diff", "truspec_status"]) {
      const esc = await call(client, name, { dir: "../elsewhere" });
      expect(esc.raw.isError, name).toBe(true);
      expect(esc.text, name).toMatch(/escapes the workspace/);
      const missing = await call(client, name, { dir: "nope" });
      expect(missing.raw.isError, name).toBe(true);
      expect(missing.text, name).toMatch(/not found/i);
    }
    await client.close();
  });

  it("status reads files only and reports what is under contract", async () => {
    const { fetch } = setup();
    ws.write("pets/other.tspec.yaml", requestYaml("Other", "/other"));
    const client = await connect({ cwd: ws.dir, fetch });
    await call(client, "truspec_record", { dir: "pets" });
    const before = fetch.calls.length;
    const s = await call(client, "truspec_status", { dir: "pets" });
    expect(fetch.calls.length).toBe(before);
    expect(s.json).toMatchObject({ requests: 2, withContract: 2, coverage: 100 });
    await client.close();
  });

  it("status lists requests that have no contract yet", async () => {
    setup();
    const client = await connect({ cwd: ws.dir });
    const s = await call(client, "truspec_status", { dir: "pets" });
    expect(s.json).toMatchObject({ requests: 1, withContract: 0, unrecorded: ["pets/get-pet.tspec.yaml"] });
    await client.close();
  });
});

describe("the execution policy", () => {
  const postRequest = (): void =>
    void ws.write("pets/create.tspec.yaml", requestYaml("Create", "/pets", 'body:\n  type: json\n  content: { name: "Rex" }\n', "POST"));

  it("is read-only for behavior tools by default: a POST is refused, unsent, and says why", async () => {
    postRequest();
    const fetch = fakeApi({ "/pets": { status: 201, body: { id: 1 } } });
    const client = await connect({ cwd: ws.dir, fetch });
    for (const name of ["truspec_record", "truspec_verify"]) {
      const r = await call(client, name, { dir: "pets" });
      expect(r.json.policy.denied[0], name).toMatchObject({ method: "POST", host: "api.test", path: "/pets" });
      expect(r.json.policy.denied[0].reason, name).toContain("read-only");
      expect(r.json.policy.note, name).toContain("cannot be changed from a tool call");
    }
    const diff = await call(client, "truspec_diff", { dir: "pets" });
    expect(diff.text).toContain("read-only");
    expect(fetch.calls).toEqual([]);
    await client.close();
  });

  it("TRUSPEC_MCP_ALLOW_WRITE=1 lifts the read-only default for behavior tools", async () => {
    postRequest();
    const fetch = fakeApi({ "/pets": { status: 201, body: { id: 1 } } });
    const client = await connect({ cwd: ws.dir, fetch, env: { TRUSPEC_MCP_ALLOW_WRITE: "1" } });
    const r = await call(client, "truspec_record", { dir: "pets" });
    expect(r.json.recorded).toHaveLength(1);
    expect(fetch.calls[0]?.method).toBe("POST");
    await client.close();
  });

  it("TRUSPEC_READ_ONLY still wins over the allow-write switch", async () => {
    postRequest();
    const fetch = fakeApi({ "/pets": { status: 201, body: { id: 1 } } });
    const client = await connect({ cwd: ws.dir, fetch, env: { TRUSPEC_MCP_ALLOW_WRITE: "1", TRUSPEC_READ_ONLY: "1" } });
    const r = await call(client, "truspec_verify", { dir: "pets" });
    expect(r.json.policy.denied).toHaveLength(1);
    expect(fetch.calls).toEqual([]);
    await client.close();
  });

  it("the host allowlist applies to the behavior tools and to the existing run tools", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch, env: { TRUSPEC_ALLOW_HOSTS: "other.test" } });
    const v = await call(client, "truspec_verify", { dir: "pets" });
    expect(v.json.policy.denied[0].reason).toContain("api.test is not in the allowlist");
    const run = await call(client, "truspec_run_request", { path: "pets/get-pet.tspec.yaml" });
    expect(run.text).toContain("allowlist");
    expect(fetch.calls).toEqual([]);
    await client.close();
  });

  it("the existing tools are unchanged when no policy is configured", async () => {
    setup();
    postRequest();
    const fetch = fakeApi({ "/pets": { status: 201, body: { id: 1 } } });
    const client = await connect({ cwd: ws.dir, fetch });
    const run = await call(client, "truspec_run_request", { path: "pets/create.tspec.yaml" });
    expect(fetch.calls[0]?.method).toBe("POST");
    expect(run.json.ok).toBe(true);
    await client.close();
  });

  it("writes an audit log with names and outcomes — never the query string or a secret", async () => {
    ws.write("pets/get-pet.tspec.yaml", requestYaml("Get pet", "/pets/1?api_key=SECRET1234567890xyz"));
    const fetch = fakeApi({ "/pets/1": { body: pet } });
    const auditFile = join(ws.dir, "logs", "audit.jsonl");
    const client = await connect({ cwd: ws.dir, fetch, env: { TRUSPEC_AUDIT_LOG: auditFile, TRUSPEC_ACTOR: "claude" } });
    await call(client, "truspec_record", { dir: "pets", runs: 1 });
    const text = readFileSync(auditFile, "utf8");
    const lines = text.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ actor: "claude", method: "GET", host: "api.test", path: "/pets/1", decision: "allow", status: 200 });
    expect(text).not.toContain("SECRET1234567890xyz");
    expect(text).not.toContain("api_key");
    await client.close();
  });

  it("defaults the audit actor to mcp", async () => {
    const { fetch } = setup();
    const auditFile = join(ws.dir, "audit.jsonl");
    const client = await connect({ cwd: ws.dir, fetch, env: { TRUSPEC_AUDIT_LOG: auditFile } });
    await call(client, "truspec_verify", { dir: "pets", allowUnrecorded: true });
    expect(JSON.parse(readFileSync(auditFile, "utf8").trim().split("\n")[0] as string).actor).toBe("mcp");
    await client.close();
  });

  it("leaves nothing behind in the workspace except the contract files", async () => {
    const { fetch } = setup();
    const client = await connect({ cwd: ws.dir, fetch });
    await call(client, "truspec_record", { dir: "pets" });
    expect(readdirSync(join(ws.dir, "pets")).sort()).toEqual(["get-pet.behavior.yaml", "get-pet.tspec.yaml"]);
    await client.close();
  });
});
