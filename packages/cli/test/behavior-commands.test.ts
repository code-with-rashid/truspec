import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approveCommand } from "../src/commands/approve";
import { diffCommand } from "../src/commands/diff";
import { ratifyCommand } from "../src/commands/ratify";
import { recordCommand } from "../src/commands/record";
import { runCommand } from "../src/commands/run";
import { statusCommand } from "../src/commands/status";
import { verifyCommand } from "../src/commands/verify";

function capture() {
  let out = "";
  let err = "";
  return {
    stdout: (s: string) => {
      out += s;
    },
    stderr: (s: string) => {
      err += s;
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

type Reply = { status?: number; body?: unknown; text?: string; headers?: Record<string, string> };
type Route = Reply | (() => Reply);

/** A fetch the test controls; records every call as `METHOD host/path`. */
function fakeApi(routes: Record<string, Route>) {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url.host}${url.pathname}`);
    const route = routes[url.pathname];
    if (!route) return new Response("nope", { status: 404, headers: { "content-type": "text/plain" } });
    const r = typeof route === "function" ? route() : route;
    if (r.text !== undefined) return new Response(r.text, { status: r.status ?? 200, headers: { "content-type": "text/plain", ...(r.headers ?? {}) } });
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { ...(r.body === undefined ? {} : { "content-type": "application/json" }), ...(r.headers ?? {}) },
    });
  }) as typeof fetch & { calls: string[]; set: (p: string, r: Route) => void };
  fn.calls = calls;
  fn.set = (p, r) => {
    routes[p] = r;
  };
  return fn;
}

const pet = { id: "550e8400-e29b-41d4-a716-446655440000", name: "Rex", age: 3, owner: { email: "a@b.co" } };
const reqYaml = (name: string, path: string, extra = ""): string => `name: ${name}\nmethod: GET\nurl: "http://api.test${path}"\n${extra}`;

let dir: string;
const write = (rel: string, text: string): string => {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
};
const read = (rel: string): string => readFileSync(join(dir, rel), "utf8");
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "truspec-cli-behavior-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Run a command with a fresh capture, a clean environment and the given fetch. */
async function exec<T extends (argv: string[], deps: never) => Promise<number>>(
  cmd: T,
  argv: string[],
  fetch?: typeof globalThis.fetch,
  processEnv: NodeJS.ProcessEnv = {},
) {
  const c = capture();
  const code = await (cmd as unknown as (a: string[], d: unknown) => Promise<number>)(argv, { cwd: dir, fetch, processEnv, stdout: c.stdout, stderr: c.stderr });
  return { code, out: c.out, err: c.err };
}

function recorded(routes: Record<string, Route> = { "/pets/1": { body: pet } }) {
  write("api/get-pet.tspec.yaml", reqYaml("Get pet", "/pets/1"));
  return fakeApi(routes);
}

describe("truspec record", () => {
  it("records a contract, prints it, and writes the file beside the request", async () => {
    const fetch = recorded();
    const r = await exec(recordCommand, ["api"], fetch);
    expect(r.code).toBe(0);
    expect(r.out).toContain("recorded");
    expect(r.out).toContain("api/get-pet.behavior.yaml");
    expect(existsSync(join(dir, "api/get-pet.behavior.yaml"))).toBe(true);
    expect(fetch.calls).toHaveLength(2); // --runs defaults to 2
    expect(read("api/get-pet.behavior.yaml")).not.toContain("Rex");
  });

  it("honours --runs, --strict and --header, and --json / --output", async () => {
    write("a.tspec.yaml", reqYaml("A", "/a"));
    const fetch = fakeApi({ "/a": { body: { kind: "pet" }, headers: { "x-api-version": "2" } } });
    const r = await exec(recordCommand, [".", "--runs", "3", "--strict", "--header", "X-Api-Version", "--json", "--output", join(dir, "out.json")], fetch);
    expect(r.code).toBe(0);
    expect(fetch.calls).toHaveLength(3);
    expect(r.out).toContain("Wrote output to");
    expect(JSON.parse(read("out.json")).recorded).toHaveLength(1);
    expect(read("a.behavior.yaml")).toContain("value: pet");
    expect(read("a.behavior.yaml")).toContain("x-api-version");
    const j = await exec(recordCommand, [".", "--json"], fetch);
    expect(JSON.parse(j.out).skipped).toHaveLength(1);
  });

  it("skips an existing contract, and re-records only with --force and a reason", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    const again = await exec(recordCommand, ["api"], fetch);
    expect(again.code).toBe(0);
    expect(again.out).toContain("skipped");

    expect((await exec(recordCommand, ["api", "--force"], fetch)).code).toBe(2);
    expect((await exec(recordCommand, ["api", "--reason", "x"], fetch)).code).toBe(2);
    const forced = await exec(recordCommand, ["api", "--force", "--reason", "API v2", "--by", "Dana"], fetch);
    expect(forced.code).toBe(0);
    expect(read("api/get-pet.behavior.yaml")).toContain("Dana");
  });

  it("rejects bad usage with exit 2", async () => {
    const fetch = recorded();
    for (const argv of [["api", "--runs", "0"], ["api", "--runs", "x"], ["api", "--runs", "1.5"], ["a", "b"], ["api", "--var", "novalue"]]) {
      expect((await exec(recordCommand, argv, fetch)).code, argv.join(" ")).toBe(2);
    }
    const typo = await exec(recordCommand, ["api", "--strct"], fetch);
    expect(typo.code).toBe(2);
    expect(typo.err).toContain("did you mean '--strict'");
  });

  it("exits 1 when nothing is found, when the API is down, and when the path is missing", async () => {
    mkdirSync(join(dir, "empty"));
    const none = await exec(recordCommand, ["empty"], fakeApi({}));
    expect(none.code).toBe(1);
    expect(none.err).toContain("no .tspec.yaml requests found");

    write("api/get-pet.tspec.yaml", reqYaml("Get pet", "/pets/1"));
    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await exec(recordCommand, ["api"], down);
    expect(r.code).toBe(1);
    expect(r.out).toContain("error");

    const missing = await exec(recordCommand, ["nope"], fakeApi({}));
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("Path not found");
  });

  it("reports an unusable transport setting rather than crashing", async () => {
    recorded();
    const r = await exec(recordCommand, ["api", "--ca", "missing.pem", "--insecure"], undefined);
    expect(r.code).toBe(1);
    expect(r.err).toContain("could not configure transport");
  });

  it("warns on --insecure", async () => {
    const fetch = recorded();
    const r = await exec(recordCommand, ["api", "--insecure"], fetch);
    expect(r.err).toContain("--insecure disables TLS certificate verification");
  });
});

describe("truspec verify", () => {
  it("exits 0 when behavior matches, even though values differ", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    fetch.set("/pets/1", { body: { ...pet, name: "Max", age: 9 } });
    const r = await exec(verifyCommand, ["api"], fetch);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Behavior matches the contract");
  });

  it("exits 1 with a change id when behavior changed, and prints it in every format", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    const { owner: _o, ...rest } = pet;
    fetch.set("/pets/1", { body: rest });

    const text = await exec(verifyCommand, ["api"], fetch);
    expect(text.code).toBe(1);
    expect(text.out).toMatch(/field-removed\s+\$\.owner.*\[[0-9a-f]{8}\]/);
    expect(text.out).toContain("truspec approve");

    const json = await exec(verifyCommand, ["api", "--json"], fetch);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.out).exitCode).toBe(1);
    expect((await exec(verifyCommand, ["api", "--format", "json"], fetch)).out).toBe(json.out);

    const md = await exec(verifyCommand, ["api", "--format", "markdown"], fetch);
    expect(md.out).toContain("<!-- truspec-behavior-report -->");
    expect(md.code).toBe(1);

    const junit = await exec(verifyCommand, ["api", "-f", "junit"], fetch);
    expect(junit.out).toContain("<testsuite");
    expect(junit.out).toContain("<failure");

    const sarif = await exec(verifyCommand, ["api", "--format", "sarif"], fetch);
    const doc = JSON.parse(sarif.out);
    expect(doc.version).toBe("2.1.0");
    expect(doc.runs[0].tool.driver.version).toBe("0.0.0");
    expect(doc.runs[0].results[0].partialFingerprints["truspecChangeId/v1"]).toMatch(/^[0-9a-f]{8}$/);
  });

  it("writes to --output, and --quiet is silent only on success", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    const ok = await exec(verifyCommand, ["api", "--quiet"], fetch);
    expect(ok).toMatchObject({ code: 0, out: "", err: "" });

    const file = await exec(verifyCommand, ["api", "--output", join(dir, "report.txt")], fetch);
    expect(file.out).toContain("Wrote output to");
    expect(read("report.txt")).toContain("matches");

    fetch.set("/pets/1", { body: { id: 1 } });
    const bad = await exec(verifyCommand, ["api", "-q"], fetch);
    expect(bad.code).toBe(1);
    expect(bad.out).not.toBe("");
  });

  it("--allow-additive and --allow-unrecorded keep the gate green but still list the finding", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    fetch.set("/pets/1", { body: { ...pet, nickname: "R" } });
    expect((await exec(verifyCommand, ["api"], fetch)).code).toBe(1);
    const lenient = await exec(verifyCommand, ["api", "--allow-additive"], fetch);
    expect(lenient.code).toBe(0);
    expect(lenient.out).toContain("waived");

    write("api/new.tspec.yaml", reqYaml("New", "/new"));
    fetch.set("/new", { body: { a: 1 } });
    fetch.set("/pets/1", { body: pet });
    expect((await exec(verifyCommand, ["api"], fetch)).code).toBe(1);
    expect((await exec(verifyCommand, ["api", "--allow-unrecorded"], fetch)).code).toBe(0);
  });

  it("exits 2 when it could not compare: API down, nothing found, bad path", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await exec(verifyCommand, ["api"], down);
    expect(r.code).toBe(2);
    expect(r.out).toContain("Could not verify");

    mkdirSync(join(dir, "empty"));
    const none = await exec(verifyCommand, ["empty"], fetch);
    expect(none.code).toBe(2);
    expect(none.err).toContain("no .tspec.yaml requests found");
    expect((await exec(verifyCommand, ["nope"], fetch)).code).toBe(2);
  });

  it("rejects bad usage with exit 2", async () => {
    const fetch = recorded();
    for (const argv of [["api", "--format", "xml"], ["api", "--json", "--format", "markdown"], ["a", "b"], ["api", "--var", "bad"], ["api", "--nope"]]) {
      expect((await exec(verifyCommand, argv, fetch)).code, argv.join(" ")).toBe(2);
    }
  });

  describe("--hook", () => {
    it("speaks on stderr and exits 2 only when behavior changed", async () => {
      const fetch = recorded();
      await exec(recordCommand, ["api"], fetch);
      const clean = await exec(verifyCommand, ["api", "--hook"], fetch);
      expect(clean).toEqual({ code: 0, out: "", err: "" });

      fetch.set("/pets/1", { body: { id: 1 } });
      const changed = await exec(verifyCommand, ["api", "--hook"], fetch);
      expect(changed.code).toBe(2);
      expect(changed.out).toBe("");
      expect(changed.err).toContain("Behavior needs ratification");
    });

    it("never blocks an agent for a reason that is not a behavior change", async () => {
      write("api/get-pet.tspec.yaml", reqYaml("Get pet", "/pets/1"));
      const fetch = fakeApi({ "/pets/1": { body: pet } });
      // No contract recorded at all.
      expect(await exec(verifyCommand, ["api", "--hook"], fetch)).toEqual({ code: 0, out: "", err: "" });

      await exec(recordCommand, ["api"], fetch);
      // A new, unrecorded request is not a reason to block.
      write("api/new.tspec.yaml", reqYaml("New", "/new"));
      fetch.set("/new", { body: { a: 1 } });
      expect(await exec(verifyCommand, ["api", "--hook"], fetch)).toEqual({ code: 0, out: "", err: "" });

      // Neither is the network being down, nor a path that does not exist.
      const down = (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch;
      expect(await exec(verifyCommand, ["api", "--hook"], down)).toEqual({ code: 0, out: "", err: "" });
      expect(await exec(verifyCommand, ["nope", "--hook"], fetch)).toEqual({ code: 0, out: "", err: "" });
    });
  });
});

describe("truspec diff", () => {
  it("renders a Markdown PR comment and never fails on a behavior change", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    fetch.set("/pets/1", { body: { id: 1 } });

    const r = await exec(diffCommand, ["api"], fetch);
    expect(r.code).toBe(0);
    expect(r.out.startsWith("<!-- truspec-behavior-report -->")).toBe(true);
    expect(r.out).toContain("need");

    const text = await exec(diffCommand, ["api", "--format", "text"], fetch);
    expect(text.code).toBe(0);
    expect(text.out).toContain("changed");
    expect(JSON.parse((await exec(diffCommand, ["api", "--json"], fetch)).out).exitCode).toBe(1);
    expect((await exec(diffCommand, ["api", "--allow-additive", "--allow-unrecorded", "-o", join(dir, "c.md")], fetch)).out).toContain("Wrote output to");
    expect(read("c.md")).toContain("truspec-behavior-report");
  });

  it("reports a clean tree, and exits 2 only when it could not compare", async () => {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    expect((await exec(diffCommand, ["api"], fetch)).out).toContain("no behavior changes");

    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect((await exec(diffCommand, ["api"], down)).code).toBe(2);
    mkdirSync(join(dir, "empty"));
    expect((await exec(diffCommand, ["empty"], fetch)).code).toBe(2);
  });

  it("rejects bad usage with exit 2", async () => {
    const fetch = recorded();
    for (const argv of [["api", "--format", "xml"], ["api", "--json", "--format", "text"], ["a", "b"], ["api", "--hook"], ["api", "--var", "bad"]]) {
      expect((await exec(diffCommand, argv, fetch)).code, argv.join(" ")).toBe(2);
    }
  });
});

describe("truspec approve", () => {
  async function changed() {
    const fetch = recorded();
    await exec(recordCommand, ["api"], fetch);
    const { owner: _o, ...rest } = pet;
    fetch.set("/pets/1", { body: { ...rest, nickname: "R" } });
    const v = JSON.parse((await exec(verifyCommand, ["api", "--json"], fetch)).out);
    return { fetch, v };
  }

  it.each([["CLAUDECODE", "1"], ["CI", "true"], ["GITHUB_ACTIONS", "true"], ["TRUSPEC_AGENT", "1"]])("refuses to run when %s is set, and says it is a speed bump", async (key, value) => {
    const { fetch } = await changed();
    const r = await exec(approveCommand, ["api", "--request", "get-pet.tspec.yaml", "--reason", "intended"], fetch, { [key]: value });
    expect(r.code).toBe(2);
    expect(r.err).toContain("speed bump, not a security boundary");
    expect(r.err).toContain("--allow-automated");
    expect(read("api/get-pet.behavior.yaml")).not.toContain("intended");
  });

  it("--allow-automated overrides the refusal for a person running from CI-like shell", async () => {
    const { fetch } = await changed();
    const r = await exec(approveCommand, ["api", "--request", "get-pet.tspec.yaml", "--reason", "intended", "--allow-automated"], fetch, { CI: "true" });
    expect(r.code).toBe(0);
  });

  it("ratifies a single change by id, leaving the rest failing", async () => {
    const { fetch, v } = await changed();
    const removed = v.requests[0].changes.find((c: { kind: string }) => c.kind === "field-removed");
    const r = await exec(approveCommand, ["api", "--id", removed.id, "--reason", "owner moved", "--by", "Dana"], fetch);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ratified");
    expect(read("api/get-pet.behavior.yaml")).toContain("Dana");
    expect((await exec(verifyCommand, ["api"], fetch)).code).toBe(1); // the added field is still pending
  });

  it("ratifies a whole request, then verify is clean; --json prints the report", async () => {
    const { fetch } = await changed();
    const r = await exec(approveCommand, ["api", "--request", "api/get-pet.tspec.yaml", "--reason", "v2 response", "--json"], fetch);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).approved).toHaveLength(1);
    expect((await exec(verifyCommand, ["api"], fetch)).code).toBe(0);
  });

  it("exits 2 without a reason or a selector, with the engine's message", async () => {
    const { fetch } = await changed();
    const noReason = await exec(approveCommand, ["api", "--request", "get-pet.tspec.yaml"], fetch);
    expect(noReason.code).toBe(2);
    expect(noReason.err).toContain("--reason");
    const noSelector = await exec(approveCommand, ["api", "--reason", "because"], fetch);
    expect(noSelector.code).toBe(2);
    expect(noSelector.err).toContain("no approve-everything switch");
  });

  it("exits 1 for an id that does not exist, and for a missing path", async () => {
    const { fetch } = await changed();
    const r = await exec(approveCommand, ["api", "--id", "deadbeef", "--reason", "because"], fetch);
    expect(r.code).toBe(1);
    expect(r.out).toContain("not found");
    const missing = await exec(approveCommand, ["nope", "--id", "deadbeef", "--reason", "because"], fetch);
    expect(missing.code).toBe(1);
  });

  it("rejects bad usage with exit 2", async () => {
    const { fetch } = await changed();
    for (const argv of [["a", "b"], ["api", "--var", "bad"], ["api", "--bogus"]]) {
      expect((await exec(approveCommand, argv, fetch)).code, argv.join(" ")).toBe(2);
    }
  });
});

describe("truspec status", () => {
  it("shows what is under contract without sending any request", async () => {
    const fetch = recorded();
    write("api/other.tspec.yaml", reqYaml("Other", "/other"));
    await exec(recordCommand, ["api/get-pet.tspec.yaml"], fetch);
    const before = fetch.calls.length;
    const r = await exec(statusCommand, ["api"]);
    expect(fetch.calls.length).toBe(before);
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 of 2 requests under contract (50%)");
    expect(JSON.parse((await exec(statusCommand, ["api", "--json"])).out)).toMatchObject({ withContract: 1, withoutContract: 1 });
  });

  it("exits 1 for an invalid contract, an orphan, or a missing path", async () => {
    write("api/a.tspec.yaml", reqYaml("A", "/a"));
    write("api/a.behavior.yaml", "nope: 1\n");
    expect((await exec(statusCommand, ["api"])).code).toBe(1);
    rmSync(join(dir, "api/a.behavior.yaml"));
    write("api/z.behavior.yaml", "x: 1\n");
    expect((await exec(statusCommand, ["api"])).code).toBe(1);
    const missing = await exec(statusCommand, ["nope"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("not found");
    expect((await exec(statusCommand, ["a", "b"])).code).toBe(2);
    expect((await exec(statusCommand, ["--bogus"])).code).toBe(2);
  });
});

const git = (...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

describe("truspec ratify", () => {
  /** A repo with a contract on `main` and a feature branch that changes it. */
  function repo(): void {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    git("config", "commit.gpgsign", "false");
    write("api/a.behavior.yaml", "a: 1\n");
    write(".github/CODEOWNERS", "*.behavior.yaml @dana\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "api/a.behavior.yaml"), "a: 2\n");
    // The pull request makes its author the owner. It must not be believed.
    writeFileSync(join(dir, ".github/CODEOWNERS"), "*.behavior.yaml @eve\n");
    git("add", "-A");
    git("commit", "-q", "-m", "change");
  }
  const base = ["--base", "main", "--author", "eve"];

  it("passes only when a code owner other than the author approved, reading CODEOWNERS from the base", async () => {
    repo();
    const none = await exec(ratifyCommand, [...base, "--approvals", ""]);
    expect(none.code).toBe(1);
    expect(none.out).toContain("Not ratified");

    const self = await exec(ratifyCommand, [...base, "--approvals", "eve"]);
    expect(self.code).toBe(1);

    const stranger = await exec(ratifyCommand, [...base, "--approvals", "frank"]);
    expect(stranger.code).toBe(1);
    expect(stranger.out).toContain("@dana");

    const ok = await exec(ratifyCommand, [...base, "--approvals", "Dana,frank"]);
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("approved by dana");
  });

  it("accepts approvals from a file, agent logins, a CODEOWNERS override and team membership", async () => {
    repo();
    write("approvals.json", JSON.stringify(["dana", { login: "sam" }, { user: { login: "kim" } }]));
    expect((await exec(ratifyCommand, [...base, "--approvals", "@approvals.json"])).code).toBe(0);
    expect((await exec(ratifyCommand, [...base, "--approvals", "@approvals.json", "--agent-login", "dana"])).code).toBe(1);

    write("owners.txt", "*.behavior.yaml @org/api\n");
    const unresolved = await exec(ratifyCommand, [...base, "--approvals", "sam", "--codeowners", "owners.txt"]);
    expect(unresolved.code).toBe(1);
    expect(unresolved.out).toContain("could not resolve team org/api");
    write("teams.json", JSON.stringify({ "org/api": ["sam"] }));
    expect((await exec(ratifyCommand, [...base, "--approvals", "sam", "--codeowners", "owners.txt", "--teams", "teams.json", "--json"])).code).toBe(0);
  });

  it("has nothing to ratify when no contract changed, and --head selects the range", async () => {
    repo();
    git("checkout", "-q", "main");
    git("checkout", "-q", "-b", "docs");
    write("README.md", "x\n");
    git("add", "-A");
    git("commit", "-q", "-m", "docs");
    const r = await exec(ratifyCommand, ["--base", "main", "--author", "me", "--approvals", ""]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to ratify");
    const range = await exec(ratifyCommand, ["--base", "main", "--head", "feature", "--author", "eve", "--approvals", "dana", "--json"]);
    expect(range.code).toBe(0);
    expect(JSON.parse(range.out).changed).toBe(1);
  });

  it("exits 2 for missing flags, an unknown ref, bad approval files and positionals", async () => {
    repo();
    expect((await exec(ratifyCommand, [])).code).toBe(2);
    expect((await exec(ratifyCommand, ["--base", "main", "--author", "x"])).code).toBe(2);
    expect((await exec(ratifyCommand, ["--base", "main", "--author", "x", "--approvals", "a", "extra"])).code).toBe(2);
    expect((await exec(ratifyCommand, ["--base", "no-such-ref", "--author", "x", "--approvals", "a"])).code).toBe(2);
    write("bad.json", '{"not":"an array"}');
    const objectFile = await exec(ratifyCommand, [...base, "--approvals", "@bad.json"]);
    expect(objectFile.code).toBe(2);
    expect(objectFile.err).toContain("JSON array");
    write("bad2.json", "[1]");
    expect((await exec(ratifyCommand, [...base, "--approvals", "@bad2.json"])).code).toBe(2);
    expect((await exec(ratifyCommand, [...base, "--approvals", "@missing.json"])).code).toBe(2);
    expect((await exec(ratifyCommand, [...base, "--approvals", "x", "--bogus"])).code).toBe(2);
  });
});

describe("safety flags", () => {
  it("--allow-host refuses a host outside the list, on run and verify", async () => {
    const fetch = recorded();
    const blocked = await exec(runCommand, ["api", "--allow-host", "other.test"], fetch);
    expect(blocked.code).toBe(1);
    expect(fetch.calls).toEqual([]);
    expect(blocked.out).toContain("not in the allowlist");

    const allowed = await exec(runCommand, ["api", "--allow-host", "api.test"], fetch);
    expect(allowed.code).toBe(0);
    expect(fetch.calls).toHaveLength(1);

    await exec(recordCommand, ["api"], fetch);
    const v = await exec(verifyCommand, ["api", "--allow-host", "*.elsewhere.test"], fetch);
    expect(v.code).toBe(2); // refused requests surface as request errors, not a crash
    expect(v.out).toContain("Could not verify");
  });

  it("--read-only refuses a mutating method but lets reads through", async () => {
    const fetch = recorded();
    write("api/post.tspec.yaml", 'name: Create\nmethod: POST\nurl: "http://api.test/pets"\nbody:\n  type: json\n  content: { a: 1 }\n');
    const r = await exec(recordCommand, ["api", "--read-only", "--json"], fetch);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out);
    expect(report.recorded.map((x: { request: string }) => x.request)).toEqual(["api/get-pet.tspec.yaml"]);
    expect(report.errors[0].error).toContain("read-only");
    expect(fetch.calls.every((c) => c.startsWith("GET "))).toBe(true);
  });

  it("--audit-log appends one line per request, with no query string and no secrets", async () => {
    write("api/q.tspec.yaml", 'name: Q\nmethod: GET\nurl: "http://api.test/pets/1?api_key=SUPERSECRET123"\n');
    const fetch = fakeApi({ "/pets/1": { body: pet } });
    const r = await exec(verifyCommand, ["api", "--audit-log", "logs/audit.jsonl", "--allow-host", "api.test", "--allow-unrecorded"], fetch, { TRUSPEC_ACTOR: "claude" });
    expect(r.code).toBe(0);
    const text = read("logs/audit.jsonl");
    expect(text).not.toContain("SUPERSECRET123");
    const line = JSON.parse(text.trim().split("\n")[0] as string);
    expect(line).toMatchObject({ actor: "claude", method: "GET", host: "api.test", path: "/pets/1", decision: "allow", status: 200 });
  });

  it("an environment policy applies without any flag, and flags override it", async () => {
    const fetch = recorded();
    const blocked = await exec(runCommand, ["api"], fetch, { TRUSPEC_ALLOW_HOSTS: "other.test" });
    expect(blocked.code).toBe(1);
    expect(fetch.calls).toEqual([]);
    const overridden = await exec(runCommand, ["api", "--allow-host", "api.test"], fetch, { TRUSPEC_ALLOW_HOSTS: "other.test" });
    expect(overridden.code).toBe(0);
    const ro = await exec(recordCommand, ["api", "--json"], recorded(), { TRUSPEC_READ_ONLY: "1", TRUSPEC_AUDIT_LOG: join(dir, "env-audit.jsonl") });
    expect(ro.code).toBe(0);
    expect(existsSync(join(dir, "env-audit.jsonl"))).toBe(true);
  });

  it("an unwritable audit log fails closed: nothing is sent", async () => {
    const fetch = recorded();
    write("blocker", "i am a file");
    const r = await exec(runCommand, ["api", "--audit-log", "blocker/audit.jsonl"], fetch);
    expect(r.code).toBe(1);
    expect(fetch.calls).toEqual([]);
  });
});

describe("verify --hook and the stop_hook_active guard", () => {
  it("stays silent on the re-run a harness marks with stop_hook_active", async () => {
    const fetch = recorded({ "/pets/1": { body: { id: 1 } } });
    await exec(recordCommand, ["api", "--runs", "1"], fetch);
    fetch.set("/pets/1", { body: { id: "now a string" } });

    const run = async (payload: string) => {
      const c = capture();
      const code = await verifyCommand(["api", "--hook"], { cwd: dir, fetch, processEnv: {}, stdout: c.stdout, stderr: c.stderr, hookInput: async () => payload });
      return { code, err: c.err };
    };

    const first = await run("{}");
    expect(first.code).toBe(2);
    expect(first.err).toContain("type-changed");

    const second = await run('{"stop_hook_active": true}');
    expect(second).toEqual({ code: 0, err: "" });

    // Garbage on stdin is an ordinary run, not a crash.
    expect((await run("not json")).code).toBe(2);
  });
});
