import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  changedContracts,
  codeownersAtRef,
  fileAtRef,
  formatRatifyText,
  matchesPattern,
  normalizeLogin,
  ownersFor,
  parseCodeowners,
  ratify,
} from "../src/behavior";
import { tmpWorkspace } from "./behavior-helpers";

const CODEOWNERS = `
# contracts belong to the API team
*.behavior.yaml @org/api-team
/billing/ @dana
/billing/**/*.behavior.yaml @dana @lee   # last match wins
`;

describe("CODEOWNERS matching", () => {
  it("parses rules, comments and owners", () => {
    const rules = parseCodeowners(CODEOWNERS);
    expect(rules).toEqual([
      { pattern: "*.behavior.yaml", owners: ["org/api-team"] },
      { pattern: "/billing/", owners: ["dana"] },
      { pattern: "/billing/**/*.behavior.yaml", owners: ["dana", "lee"] },
    ]);
    expect(normalizeLogin(" @Dana ")).toBe("dana");
  });

  it.each([
    ["*.behavior.yaml", "a/b/c.behavior.yaml", true],
    ["*.behavior.yaml", "c.behavior.yaml", true],
    ["/c.behavior.yaml", "a/c.behavior.yaml", false],
    ["/a/", "a/b/c.yaml", true],
    ["a/", "x/a/b.yaml", true],
    ["a/b/", "x/a/b/c.yaml", false],
    ["docs/*", "docs/x.md", true],
    ["docs/*", "docs/x/y.md", true],
    ["/docs/*.md", "docs/x/y.md", false],
    ["/billing/**/*.behavior.yaml", "billing/v1/x.behavior.yaml", true],
    ["/billing/**/*.behavior.yaml", "billing/x.behavior.yaml", true],
    ["/billing/**/*.behavior.yaml", "other/x.behavior.yaml", false],
    ["a?.yaml", "ab.yaml", true],
    ["a?.yaml", "a/b.yaml", false],
    ["x.y", "xzy", false],
  ])("matchesPattern(%s, %s) = %s", (pattern, path, expected) => {
    expect(matchesPattern(pattern, path)).toBe(expected);
  });

  it("the last matching rule wins", () => {
    const rules = parseCodeowners(CODEOWNERS);
    expect(ownersFor("pets/x.behavior.yaml", rules)).toEqual(["org/api-team"]);
    expect(ownersFor("billing/v1/x.behavior.yaml", rules)).toEqual(["dana", "lee"]);
    expect(ownersFor("README.md", rules)).toEqual([]);
  });
});

describe("ratify", () => {
  const changed = [{ path: "pets/get.behavior.yaml", status: "M" as const }];

  it("has nothing to ratify when no contract changed", () => {
    const r = ratify({ changed: [], author: "me", approvals: [] });
    expect(r).toMatchObject({ ok: true, changed: 0 });
    expect(formatRatifyText(r)).toContain("nothing to ratify");
  });

  it("without CODEOWNERS, any approver other than the author counts", () => {
    expect(ratify({ changed, author: "me", approvals: [] }).ok).toBe(false);
    expect(ratify({ changed, author: "me", approvals: ["Me"] }).ok).toBe(false);
    expect(ratify({ changed, author: "me", approvals: ["you"] })).toMatchObject({ ok: true, requirements: [{ satisfiedBy: "you" }] });
  });

  it("an agent or bot approval never counts, and the reason says why", () => {
    const r = ratify({ changed, author: "me", approvals: ["claude-agent", "dependabot[bot]", "ci-bot"], agentLogins: ["Claude-Agent"] });
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toContain("cannot count");
  });

  it("requires a code owner when CODEOWNERS covers the file", () => {
    const base = { changed: [{ path: "billing/x.behavior.yaml", status: "M" as const }], author: "me", codeowners: CODEOWNERS };
    expect(ratify({ ...base, approvals: ["random"] }).ok).toBe(false);
    expect(ratify({ ...base, approvals: ["Lee"] })).toMatchObject({ ok: true, requirements: [{ satisfiedBy: "lee" }] });
  });

  it("resolves team owners from supplied membership, and fails closed when it cannot", () => {
    const base = { changed, author: "me", codeowners: CODEOWNERS, approvals: ["sam"] };
    const unresolved = ratify(base);
    expect(unresolved.ok).toBe(false);
    expect(unresolved.reasons[0]).toContain("could not resolve team org/api-team");
    expect(ratify({ ...base, teams: { "org/api-team": ["Sam"] } }).ok).toBe(true);
    expect(ratify({ ...base, teams: { "org/api-team": ["other"] } }).ok).toBe(false);
  });

  it("the author cannot ratify their own change even as the only code owner", () => {
    const r = ratify({ changed: [{ path: "billing/x.behavior.yaml", status: "M" }], author: "dana", approvals: ["dana"], codeowners: "/billing/ @dana" });
    expect(r.ok).toBe(false);
  });

  it("deleting and adding a contract both need ratification, each independently", () => {
    const r = ratify({
      changed: [
        { path: "a.behavior.yaml", status: "D" },
        { path: "b.behavior.yaml", status: "A" },
      ],
      author: "me",
      approvals: ["you"],
      codeowners: "a.behavior.yaml @someone-else\n",
    });
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toContain("a.behavior.yaml (deleted)");
    expect(r.requirements[1]?.satisfiedBy).toBe("you");
    expect(formatRatifyText(r)).toContain("Not ratified");
    expect(formatRatifyText({ ...r, ok: true, reasons: [] })).toContain("Ratified");
  });
});

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

describe("reading a pull request from git", () => {
  it("lists changed contracts by merge base, and reads CODEOWNERS from the base ref", () => {
    const ws = tmpWorkspace();
    try {
      git(ws.dir, "init", "-q", "-b", "main");
      git(ws.dir, "config", "user.email", "t@example.com");
      git(ws.dir, "config", "user.name", "T");
      git(ws.dir, "config", "commit.gpgsign", "false");
      ws.write("keep.behavior.yaml", "a: 1\n");
      ws.write("change.behavior.yaml", "a: 1\n");
      ws.write("gone.behavior.yaml", "a: 1\n");
      ws.write("README.md", "x\n");
      ws.write(".github/CODEOWNERS", "*.behavior.yaml @dana\n");
      git(ws.dir, "add", "-A");
      git(ws.dir, "commit", "-q", "-m", "base");

      git(ws.dir, "checkout", "-q", "-b", "feature");
      writeFileSync(join(ws.dir, "change.behavior.yaml"), "a: 2\n");
      ws.write("new.behavior.yaml", "a: 1\n");
      git(ws.dir, "rm", "-q", "gone.behavior.yaml");
      writeFileSync(join(ws.dir, "README.md"), "changed\n");
      writeFileSync(join(ws.dir, ".github/CODEOWNERS"), "*.behavior.yaml @me\n");
      git(ws.dir, "add", "-A");
      git(ws.dir, "commit", "-q", "-m", "feature");

      // The base moves on after the branch was cut: it must not show up as the branch's change.
      git(ws.dir, "checkout", "-q", "main");
      ws.write("other.behavior.yaml", "a: 1\n");
      git(ws.dir, "add", "-A");
      git(ws.dir, "commit", "-q", "-m", "main moves");
      git(ws.dir, "checkout", "-q", "feature");

      expect(changedContracts(ws.dir, "main")).toEqual([
        { path: "change.behavior.yaml", status: "M" },
        { path: "gone.behavior.yaml", status: "D" },
        { path: "new.behavior.yaml", status: "A" },
      ]);
      expect(fileAtRef(ws.dir, "main", "README.md")).toBe("x\n");
      expect(fileAtRef(ws.dir, "main", "nope.txt")).toBeUndefined();
      // The PR rewrote CODEOWNERS to name its author; the base copy is what must be trusted.
      expect(codeownersAtRef(ws.dir, "main")).toContain("@dana");
      expect(codeownersAtRef(ws.dir, "HEAD")).toContain("@me");
      expect(codeownersAtRef(ws.dir, "no-such-ref")).toBeUndefined();
    } finally {
      ws.cleanup();
    }
  });
});
