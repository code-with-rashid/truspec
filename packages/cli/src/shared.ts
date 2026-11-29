import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { guardFetch, mergePolicy, policyFromEnv, type SafetyPolicy } from "@truspec/core/safety";
import { buildFetch, mergeTransport, transportFromEnv } from "./transport";
import type { CommandDeps } from "./commands/deps";
import { num } from "./commands/deps";

declare const __TRUSPEC_VERSION__: string | undefined;
export const CLI_VERSION = typeof __TRUSPEC_VERSION__ === "string" ? __TRUSPEC_VERSION__ : "0.0.0";

/**
 * The flag values the transport and safety options share. Each command still declares its own
 * `const options = {…}` literally — `documented-flags.test.ts` and `help-text.test.ts` read those
 * literals to learn what a command accepts, so a spread from here would hide the flags from the
 * very gates that keep the docs honest.
 */
export interface NetworkValues {
  insecure?: boolean;
  proxy?: string;
  "no-proxy"?: string;
  ca?: string[];
  "client-cert"?: string;
  "client-key"?: string;
  "client-key-passphrase"?: string;
  "allow-host"?: string[];
  "read-only"?: boolean;
  "audit-log"?: string;
}

/**
 * Parse repeated `--var name=value` flags into a variable map. These win over the environment,
 * so CI can inject a per-branch base URL or a one-off id without editing a file.
 */
export function parseVarFlags(flags: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of flags) {
    const eq = raw.indexOf("=");
    if (eq <= 0) throw new Error(`Invalid --var "${raw}" — expected name=value`);
    out[raw.slice(0, eq)] = raw.slice(eq + 1);
  }
  return out;
}

/**
 * Wrap `base` in the safety policy the flags and environment ask for, or return it unchanged when
 * they ask for nothing. Environment first, explicit flags over it: a harness hook can set the
 * boundary once (`TRUSPEC_ALLOW_HOSTS`, `TRUSPEC_READ_ONLY`, `TRUSPEC_AUDIT_LOG`) and every TruSpec
 * process under it inherits it, while a person at a shell can still narrow it per invocation.
 *
 * An injected `fetch` (tests, embedding) is guarded too — the boundary is a property of the
 * process, not of which transport happens to be underneath.
 */
export function applySafety(
  d: CommandDeps,
  base: typeof globalThis.fetch | undefined,
  values: Pick<NetworkValues, "allow-host" | "read-only" | "audit-log">,
): typeof globalThis.fetch | undefined {
  const explicit: SafetyPolicy = {
    allowHosts: values["allow-host"] && values["allow-host"].length > 0 ? values["allow-host"] : undefined,
    readOnly: values["read-only"] ? true : undefined,
    auditFile: values["audit-log"] ? resolve(d.cwd, values["audit-log"]) : undefined,
    actor: d.processEnv.TRUSPEC_ACTOR || undefined,
  };
  const fromEnv = policyFromEnv(d.processEnv);
  const hasExplicit = explicit.allowHosts !== undefined || explicit.readOnly !== undefined || explicit.auditFile !== undefined;
  if (!fromEnv && !hasExplicit) return base;
  const policy = mergePolicy(fromEnv, explicit);
  // Fail closed *before* the first request: a log that cannot be opened for appending means the
  // run could not be accounted for, so nothing is sent. (The guard also refuses mid-run if a write
  // later fails, but by then the request it was recording has already left.)
  if (policy.auditFile) {
    try {
      mkdirSync(dirname(policy.auditFile), { recursive: true });
      appendFileSync(policy.auditFile, "");
    } catch (e) {
      throw new Error(`audit log is not writable (${policy.auditFile}): ${(e as Error).message}. No request was sent.`);
    }
  }
  return guardFetch(base, policy);
}

/** Everything a command needs to send requests: the transport, guarded by the safety policy. */
export function buildNetwork(d: CommandDeps, values: NetworkValues): { fetch?: typeof globalThis.fetch } | { error: string } {
  let transportFetch: typeof globalThis.fetch | undefined;
  try {
    transportFetch = buildFetch(
      mergeTransport(transportFromEnv(d.processEnv), {
        insecure: values.insecure,
        proxy: values.proxy,
        noProxy: values["no-proxy"],
        ca: values.ca,
        clientCert: values["client-cert"],
        clientKey: values["client-key"],
        clientKeyPassphrase: values["client-key-passphrase"],
      }),
      d.cwd,
    );
  } catch (e) {
    return { error: `Error: could not configure transport: ${(e as Error).message}\n` };
  }
  if (values.insecure) {
    // Loud on purpose, as in `run`: an unverified connection cannot detect a man in the middle.
    d.stderr("Warning: --insecure disables TLS certificate verification for this run.\n");
  }
  let fetch: typeof globalThis.fetch | undefined;
  try {
    fetch = applySafety(d, d.fetch ?? transportFetch, values);
  } catch (e) {
    return { error: `Error: ${(e as Error).message}
` };
  }
  return fetch ? { fetch } : {};
}

export interface RunFlagValues extends NetworkValues {
  env?: string;
  spec?: string;
  var?: string[];
  grep?: string;
  tag?: string[];
  timeout?: string;
}

/** The run options every behavior command shares, resolved from its flags. */
export function buildRunOptions(
  d: CommandDeps,
  values: RunFlagValues,
): { opts: import("@truspec/core/behavior").BehaviorRunOptions } | { error: string } {
  let vars: Record<string, string>;
  try {
    vars = parseVarFlags(values.var ?? []);
  } catch (e) {
    return { error: `${(e as Error).message}\n` };
  }
  const net = buildNetwork(d, values);
  if ("error" in net) return net;
  return {
    opts: {
      env: values.env,
      spec: values.spec,
      vars,
      grep: values.grep,
      tags: values.tag,
      timeoutMs: num(values.timeout),
      cwd: d.cwd,
      now: d.now,
      processEnv: d.processEnv,
      ...(net.fetch ? { fetch: net.fetch } : {}),
    },
  };
}
