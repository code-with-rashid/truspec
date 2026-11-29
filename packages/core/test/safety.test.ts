import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AuditEvent,
  PolicyViolation,
  guardFetch,
  hostAllowed,
  looksAutomated,
  mergePolicy,
  policyFromEnv,
} from "../src/safety";
import { tmpWorkspace } from "./behavior-helpers";

const ok = (async () => new Response("{}", { status: 200 })) as typeof globalThis.fetch;

describe("host allowlist matching", () => {
  it("matches exact hosts, ports and wildcard labels only", () => {
    expect(hostAllowed("api.example.com", ["api.example.com"])).toBe(true);
    expect(hostAllowed("api.example.com:8443", ["api.example.com"])).toBe(true);
    expect(hostAllowed("api.example.com:8443", ["api.example.com:8443"])).toBe(true);
    expect(hostAllowed("api.example.com:9", ["api.example.com:8443"])).toBe(false);
    expect(hostAllowed("a.b.example.com", ["*.example.com"])).toBe(true);
    expect(hostAllowed("example.com", ["*.example.com"])).toBe(false);
    expect(hostAllowed("evilexample.com", ["*.example.com"])).toBe(false);
    expect(hostAllowed("example.com.evil.io", ["example.com"])).toBe(false);
    expect(hostAllowed("API.Example.COM", ["api.example.com"])).toBe(true);
    expect(hostAllowed("x.io", ["", "  "])).toBe(false);
  });
});

describe("guardFetch", () => {
  it("allows a listed host, refuses an unlisted one, and audits both without secrets", async () => {
    const ws = tmpWorkspace();
    try {
      const auditFile = join(ws.dir, "logs", "audit.jsonl");
      const events: AuditEvent[] = [];
      const f = guardFetch(ok, { allowHosts: ["api.test"], auditFile, actor: "mcp", onEvent: (e) => events.push(e) });
      expect((await f("https://api.test/pets?api_key=SECRET123456")).status).toBe(200);
      await expect(f("https://evil.test/steal")).rejects.toMatchObject({ name: "PolicyViolation", code: "host-not-allowed" });
      const lines = readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as AuditEvent);
      expect(lines.map((l) => [l.decision, l.host, l.path, l.actor])).toEqual([
        ["allow", "api.test", "/pets", "mcp"],
        ["deny", "evil.test", "/steal", "mcp"],
      ]);
      expect(readFileSync(auditFile, "utf8")).not.toContain("SECRET123456");
      expect(events).toHaveLength(2);
    } finally {
      ws.cleanup();
    }
  });

  it("refuses mutating methods in read-only mode, including via a Request object", async () => {
    const f = guardFetch(ok, { readOnly: true });
    expect((await f("https://a.test/x", { method: "get" })).status).toBe(200);
    expect((await f("https://a.test/x", { method: "HEAD" })).status).toBe(200);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await expect(f("https://a.test/x", { method })).rejects.toBeInstanceOf(PolicyViolation);
    }
    await expect(f(new Request("https://a.test/x", { method: "DELETE" }))).rejects.toMatchObject({ code: "method-not-allowed" });
  });

  it("audits transport failures by class, never by message", async () => {
    const events: AuditEvent[] = [];
    const boom = (async () => {
      throw new TypeError("fetch failed: https://a.test/x?token=SECRET123456");
    }) as unknown as typeof globalThis.fetch;
    const f = guardFetch(boom, { onEvent: (e) => events.push(e) });
    await expect(f("https://a.test/x")).rejects.toThrow();
    expect(events[0]).toMatchObject({ decision: "allow", error: "TypeError" });
    expect(JSON.stringify(events)).not.toContain("SECRET123456");
  });

  it("fails closed when the audit log cannot be written", async () => {
    const f = guardFetch(ok, { auditFile: "/proc/definitely/not/writable/\0/audit.jsonl" });
    await expect(f("https://a.test/x")).rejects.toThrow(/audit log is not writable/);
  });

  it("defaults to the global fetch and the cli actor", async () => {
    const events: AuditEvent[] = [];
    const f = guardFetch(undefined, { allowHosts: ["nope.invalid"], onEvent: (e) => events.push(e) });
    await expect(f("https://other.invalid/")).rejects.toBeInstanceOf(PolicyViolation);
    expect(events[0]?.actor).toBe("cli");
  });
});

describe("environment policy", () => {
  it("reads allowlist, read-only, audit file and actor", () => {
    expect(policyFromEnv({})).toBeUndefined();
    expect(policyFromEnv({ TRUSPEC_ACTOR: "claude" })).toBeUndefined();
    expect(policyFromEnv({ TRUSPEC_ALLOW_HOSTS: "a.test, b.test ,", TRUSPEC_READ_ONLY: "1", TRUSPEC_AUDIT_LOG: "/tmp/a.jsonl", TRUSPEC_ACTOR: "claude" })).toEqual({
      allowHosts: ["a.test", "b.test"],
      readOnly: true,
      auditFile: "/tmp/a.jsonl",
      actor: "claude",
    });
    expect(policyFromEnv({ TRUSPEC_READ_ONLY: "false" })).toBeUndefined();
  });

  it("explicit settings override the environment, and unset ones do not", () => {
    expect(mergePolicy({ readOnly: true, allowHosts: ["a.test"] }, { allowHosts: ["b.test"], readOnly: undefined })).toEqual({ readOnly: true, allowHosts: ["b.test"] });
    expect(mergePolicy(undefined, { readOnly: true })).toEqual({ readOnly: true });
  });

  it("recognises agent and CI environments", () => {
    expect(looksAutomated({})).toBe(false);
    expect(looksAutomated({ CLAUDECODE: "1" })).toBe(true);
    expect(looksAutomated({ CI: "true" })).toBe(true);
    expect(looksAutomated({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(looksAutomated({ TRUSPEC_AGENT: "yes" })).toBe(true);
    expect(existsSync("/")).toBe(true);
  });
});
