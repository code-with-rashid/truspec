import { execFileSync } from "node:child_process";

/**
 * Ratification: who may approve a change to a behavior contract.
 *
 * The rule the rest of TruSpec leans on is that the author of a change is never the judge of it.
 * A pull request that edits a `*.behavior.yaml` file has *changed what the API is promised to do*,
 * so it passes only if someone other than the author — and other than any agent identity — who is
 * a code owner of that file has approved it. Deleting a contract counts as changing it.
 *
 * This module is pure policy over data (changed files, reviewers, CODEOWNERS). Fetching reviews is
 * the CI step's job; the host's branch protection is what makes the result binding.
 */

export interface CodeownersRule {
  pattern: string;
  owners: string[];
}

export function parseCodeowners(text: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    if (pattern) rules.push({ pattern, owners: owners.map(normalizeLogin) });
  }
  return rules;
}

/** Lower-case a login and drop a leading `@`. Teams keep their `org/team` form. */
export const normalizeLogin = (s: string): string => s.trim().replace(/^@/, "").toLowerCase();

/** gitignore-style match, as CODEOWNERS uses: anchored with `/`, `*` stays in a segment, `**` crosses. */
export function matchesPattern(pattern: string, path: string): boolean {
  let p = pattern;
  const anchored = p.startsWith("/");
  if (anchored) p = p.slice(1);
  const dirOnly = p.endsWith("/");
  if (dirOnly) p = p.slice(0, -1);
  const body = p
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\u0000")
    .replace(/\/\*\*/g, "\u0001")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, "(?:.*/)?")
    .replace(/\u0001/g, "(?:/.*)?");
  const prefix = anchored || p.includes("/") ? "^" : "^(?:.*/)?";
  const suffix = dirOnly ? "/.*$" : "(?:/.*)?$";
  return new RegExp(prefix + body + suffix).test(path);
}

/** Owners of `path`: the last matching rule wins, as on GitHub. */
export function ownersFor(path: string, rules: CodeownersRule[]): string[] {
  let found: string[] = [];
  for (const r of rules) if (matchesPattern(r.pattern, path)) found = r.owners;
  return found;
}

export interface ChangedFile {
  path: string;
  status: "A" | "M" | "D";
}

export interface RatifyInput {
  /** Contract files the pull request adds, modifies, renames or deletes. */
  changed: ChangedFile[];
  /** Login of the pull request's author. */
  author: string;
  /** Logins whose latest review is an approval (dismissed and stale ones already removed). */
  approvals: string[];
  /** Identities that may never ratify, whatever their review says (agent accounts, bots). */
  agentLogins?: string[];
  /** The text of CODEOWNERS **as it is on the base branch**, so a PR cannot make itself its owner. */
  codeowners?: string;
  /** Team membership, `org/team` → logins, for CODEOWNERS entries that name a team. */
  teams?: Record<string, string[]>;
}

export interface RatifyRequirement {
  path: string;
  status: ChangedFile["status"];
  owners: string[];
  /** The eligible approver who satisfied it, when one did. */
  satisfiedBy?: string;
}

export interface RatifyResult {
  ok: boolean;
  /** How many contract files changed; `0` means there was nothing to ratify. */
  changed: number;
  requirements: RatifyRequirement[];
  reasons: string[];
}

const isBot = (login: string): boolean => login.endsWith("[bot]") || login.endsWith("-bot");

export function ratify(input: RatifyInput): RatifyResult {
  const author = normalizeLogin(input.author);
  const agents = new Set((input.agentLogins ?? []).map(normalizeLogin));
  const teams = Object.fromEntries(Object.entries(input.teams ?? {}).map(([k, v]) => [normalizeLogin(k), v.map(normalizeLogin)]));
  const rules = input.codeowners ? parseCodeowners(input.codeowners) : [];

  const eligible = [...new Set(input.approvals.map(normalizeLogin))].filter((l) => l !== author && !agents.has(l) && !isBot(l));
  const ineligible = [...new Set(input.approvals.map(normalizeLogin))].filter((l) => !eligible.includes(l));

  const requirements: RatifyRequirement[] = [];
  const reasons: string[] = [];

  for (const f of input.changed) {
    const owners = ownersFor(f.path, rules);
    const req: RatifyRequirement = { path: f.path, status: f.status, owners };
    if (owners.length === 0) {
      const who = eligible[0];
      if (who) req.satisfiedBy = who;
      else reasons.push(`${f.path} (${verb(f.status)}) needs an approval from someone other than the author${ineligible.length ? `; ${ineligible.join(", ")} cannot count (author, agent, or bot)` : ""}`);
    } else {
      const unresolved: string[] = [];
      let hit: string | undefined;
      for (const o of owners) {
        if (o.includes("/")) {
          const members = teams[o];
          if (!members) unresolved.push(o);
          else hit ??= eligible.find((l) => members.includes(l));
        } else {
          hit ??= eligible.find((l) => l === o);
        }
      }
      if (hit) req.satisfiedBy = hit;
      else {
        const note = unresolved.length ? ` (could not resolve team ${unresolved.join(", ")}; pass its members)` : "";
        reasons.push(`${f.path} (${verb(f.status)}) needs an approval from a code owner: ${owners.map((o) => `@${o}`).join(", ")}${note}`);
      }
    }
    requirements.push(req);
  }
  return { ok: reasons.length === 0, changed: input.changed.length, requirements, reasons };
}

const verb = (s: ChangedFile["status"]): string => (s === "A" ? "added" : s === "D" ? "deleted" : "modified");

/**
 * Contract files that differ between `base` and `head`, by merge base (`base...head`), so a stale
 * base branch does not report other people's changes. A rename is reported as a delete plus an add.
 */
export function changedContracts(cwd: string, base: string, head = "HEAD", glob = "*.behavior.yaml"): ChangedFile[] {
  const out = execFileSync("git", ["diff", "--name-status", "-z", "--no-renames", `${base}...${head}`, "--", glob], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parts = out.split("\0").filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] as string;
    const path = parts[i + 1] as string;
    if (status === "A" || status === "M" || status === "D") files.push({ path, status });
    else files.push({ path, status: "M" });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** Read a file as it is on `ref` (for CODEOWNERS on the base branch). `undefined` if it is not there. */
export function fileAtRef(cwd: string, ref: string, path: string): string | undefined {
  try {
    return execFileSync("git", ["show", `${ref}:${path}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

/** Where GitHub looks for CODEOWNERS, in order of precedence. */
export const CODEOWNERS_LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

export function codeownersAtRef(cwd: string, ref: string): string | undefined {
  for (const p of CODEOWNERS_LOCATIONS) {
    const t = fileAtRef(cwd, ref, p);
    if (t !== undefined) return t;
  }
  return undefined;
}

export function formatRatifyText(r: RatifyResult): string {
  if (r.changed === 0) return "No behavior contracts changed; nothing to ratify.\n";
  const lines = r.requirements.map((q) => `${q.satisfiedBy ? "✓" : "✗"} ${q.path} (${verb(q.status)})${q.satisfiedBy ? `  approved by ${q.satisfiedBy}` : ""}`);
  lines.push("", r.ok ? `Ratified: ${r.changed} contract file${r.changed === 1 ? "" : "s"} approved by someone other than the author.` : "Not ratified:");
  for (const reason of r.reasons) lines.push(`  - ${reason}`);
  return `${lines.join("\n")}\n`;
}
