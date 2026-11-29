import { type AuditEvent, type SafetyPolicy, guardFetch, policyFromEnv } from "@truspec/core/safety";
import type { ToolContext } from "./tools";

/**
 * The execution boundary for an MCP session.
 *
 * Everything an agent asks this server to send goes through `guardFetch`, configured from the
 * environment the server was *launched* in — an operator's decision, not the model's. Two postures:
 *
 * - the existing tools (`run_request`, `run_collection`, `contract`, `drift --live`) are unchanged
 *   unless the operator sets `TRUSPEC_ALLOW_HOSTS`, `TRUSPEC_READ_ONLY` or `TRUSPEC_AUDIT_LOG`;
 * - the behavior tools (`record`, `verify`, `diff`) are **read-only by default**, so an agent cannot
 *   use them to POST or DELETE. `TRUSPEC_MCP_ALLOW_WRITE=1` lifts that for them.
 */

const truthy = (v: string | undefined): boolean => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());

export interface PolicyScope {
  ctx: ToolContext;
  /** Requests this call's policy refused, so the result can say so plainly. */
  denials: AuditEvent[];
}

export function actorFrom(env: NodeJS.ProcessEnv): string {
  return env.TRUSPEC_ACTOR?.trim() || "mcp";
}

/** A tool context whose `fetch` obeys the session policy. `behavior` selects the read-only default. */
export function scopeFor(base: ToolContext, env: NodeJS.ProcessEnv, behavior: boolean): PolicyScope {
  const fromEnv = policyFromEnv(env);
  const denials: AuditEvent[] = [];
  if (!behavior && !fromEnv) return { ctx: base, denials };

  const policy: SafetyPolicy = {
    ...(fromEnv ?? {}),
    actor: actorFrom(env),
    ...(behavior && !truthy(env.TRUSPEC_MCP_ALLOW_WRITE) ? { readOnly: true } : {}),
    onEvent: (e) => {
      if (e.decision === "deny") denials.push(e);
    },
  };
  return { ctx: { ...base, fetch: guardFetch(base.fetch, policy) }, denials };
}

/** Attach a plain-language note when the policy refused something, so it is never mistaken for an outage. */
export function withDenials<T extends object>(result: T, denials: AuditEvent[]): T & { policy?: { denied: Array<{ method: string; host: string; path: string; reason?: string }>; note: string } } {
  if (denials.length === 0) return result;
  return {
    ...result,
    policy: {
      denied: denials.map((d) => ({ method: d.method, host: d.host, path: d.path, ...(d.reason ? { reason: d.reason } : {}) })),
      note: "TruSpec's execution policy refused these requests; they were not sent. The policy is set by whoever launched this MCP server (TRUSPEC_ALLOW_HOSTS, TRUSPEC_READ_ONLY, TRUSPEC_MCP_ALLOW_WRITE) and cannot be changed from a tool call.",
    },
  };
}
