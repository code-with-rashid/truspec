import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * The execution boundary for requests an agent asks TruSpec to send.
 *
 * Three promises, each enforced where the request leaves the process rather than in the prompt:
 * a request may only reach hosts the operator allowed, a read-only session sends no mutating
 * method, and every request — allowed or refused — leaves one line in an audit log that carries
 * names and outcomes, never credentials, query strings, headers or bodies.
 *
 * It wraps `fetch`, and TruSpec's runner follows redirects one hop at a time through `fetch`, so a
 * redirect to a host outside the allowlist is refused like any other request.
 */

export const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"] as const;

export interface AuditEvent {
  /** ISO timestamp. */
  ts: string;
  /** Who asked: `cli`, `mcp`, `agent`, or whatever `TRUSPEC_ACTOR` says. */
  actor: string;
  method: string;
  host: string;
  /** Path only — the query string is dropped because it is where API keys end up. */
  path: string;
  decision: "allow" | "deny";
  /** Why a request was refused. */
  reason?: string;
  status?: number;
  durationMs?: number;
  /** Error class for a transport failure, never its message (which can echo the URL). */
  error?: string;
}

export interface SafetyPolicy {
  /** Hosts a request may reach: `api.example.com`, `*.example.com`, or `host:port`. Unset = any. */
  allowHosts?: string[];
  /** Refuse every method that can change state. */
  readOnly?: boolean;
  /** Append one JSON object per request to this file. */
  auditFile?: string;
  actor?: string;
  /** Called with every audit event (tests, embedding). */
  onEvent?: (e: AuditEvent) => void;
}

export type ViolationCode = "host-not-allowed" | "method-not-allowed";

export class PolicyViolation extends Error {
  constructor(
    readonly code: ViolationCode,
    message: string,
  ) {
    super(message);
    this.name = "PolicyViolation";
  }
}

/** Does `host` (with optional port) match an allowlist entry? Entries match whole labels only. */
export function hostAllowed(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase();
  const bare = h.replace(/:\d+$/, "");
  return patterns.some((raw) => {
    const p = raw.trim().toLowerCase();
    if (!p) return false;
    if (p.startsWith("*.")) {
      const suffix = p.slice(1); // ".example.com"
      return bare.endsWith(suffix) && bare.length > suffix.length;
    }
    return p.includes(":") ? h === p : bare === p;
  });
}

function write(policy: SafetyPolicy, e: AuditEvent): void {
  policy.onEvent?.(e);
  if (!policy.auditFile) return;
  try {
    mkdirSync(dirname(policy.auditFile), { recursive: true });
    appendFileSync(policy.auditFile, `${JSON.stringify(e)}\n`);
  } catch {
    // An unwritable log must not turn into a silent request: fail closed.
    throw new PolicyViolation("host-not-allowed", `audit log is not writable (${policy.auditFile}); refusing to send a request that cannot be recorded`);
  }
}

/** Prove the audit log can be appended to *before* a request goes out, so a broken log fails closed. */
function checkAuditWritable(policy: SafetyPolicy): void {
  if (!policy.auditFile) return;
  try {
    mkdirSync(dirname(policy.auditFile), { recursive: true });
    appendFileSync(policy.auditFile, "");
  } catch {
    throw new PolicyViolation("host-not-allowed", `audit log is not writable (${policy.auditFile}); refusing to send a request that cannot be recorded`);
  }
}

/** Wrap a `fetch` so every request obeys `policy`. */
export function guardFetch(base: typeof globalThis.fetch | undefined, policy: SafetyPolicy): typeof globalThis.fetch {
  const inner = base ?? globalThis.fetch;
  const actor = policy.actor ?? "cli";
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET") ?? "GET").toUpperCase();
    const base_ = { ts: new Date().toISOString(), actor, method, host: url.host, path: url.pathname };
    checkAuditWritable(policy);

    if (policy.allowHosts && policy.allowHosts.length > 0 && !hostAllowed(url.host, policy.allowHosts)) {
      const reason = `host ${url.host} is not in the allowlist`;
      write(policy, { ...base_, decision: "deny", reason });
      throw new PolicyViolation("host-not-allowed", `${reason} (allowed: ${policy.allowHosts.join(", ")})`);
    }
    if (policy.readOnly && !(SAFE_METHODS as readonly string[]).includes(method)) {
      const reason = `${method} is not allowed in read-only mode`;
      write(policy, { ...base_, decision: "deny", reason });
      throw new PolicyViolation("method-not-allowed", reason);
    }

    const started = Date.now();
    try {
      const res = await inner(input, init);
      write(policy, { ...base_, decision: "allow", status: res.status, durationMs: Date.now() - started });
      return res;
    } catch (e) {
      write(policy, { ...base_, decision: "allow", durationMs: Date.now() - started, error: (e as Error).name || "Error" });
      throw e;
    }
  }) as typeof globalThis.fetch;
}

const truthy = (v: string | undefined): boolean => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

/**
 * Read a policy from the environment, so a harness hook or an MCP launcher can set the boundary
 * once and every TruSpec process under it inherits it. Returns `undefined` when nothing is set.
 */
export function policyFromEnv(env: NodeJS.ProcessEnv): SafetyPolicy | undefined {
  const hosts = env.TRUSPEC_ALLOW_HOSTS?.split(",").map((s) => s.trim()).filter(Boolean);
  const policy: SafetyPolicy = {
    ...(hosts && hosts.length > 0 ? { allowHosts: hosts } : {}),
    ...(truthy(env.TRUSPEC_READ_ONLY) ? { readOnly: true } : {}),
    ...(env.TRUSPEC_AUDIT_LOG ? { auditFile: env.TRUSPEC_AUDIT_LOG } : {}),
    ...(env.TRUSPEC_ACTOR ? { actor: env.TRUSPEC_ACTOR } : {}),
  };
  const { actor: _a, ...rest } = policy;
  return Object.keys(rest).length > 0 ? policy : undefined;
}

/** Merge explicit settings over the environment's. Lists replace, they do not widen. */
export function mergePolicy(fromEnv: SafetyPolicy | undefined, explicit: SafetyPolicy): SafetyPolicy {
  return { ...(fromEnv ?? {}), ...Object.fromEntries(Object.entries(explicit).filter(([, v]) => v !== undefined)) };
}

/** True when this process looks like it is being driven by a coding agent or a CI runner. */
export function looksAutomated(env: NodeJS.ProcessEnv): boolean {
  return truthy(env.TRUSPEC_AGENT) || truthy(env.CLAUDECODE) || truthy(env.CI) || truthy(env.GITHUB_ACTIONS);
}
