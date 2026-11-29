import { parseArgs } from "node:util";
import { approveChanges, formatApproveText } from "@truspec/core/behavior";
import { looksAutomated } from "@truspec/core/safety";
import { argError } from "../args";
import { type CommandDeps, emit, resolveDeps } from "./deps";
import { buildRunOptions } from "../shared";

const USAGE =
  "Usage: truspec approve [<dir>] (--id <change> | --request <file>) --reason <text> [--by <name>]\n" +
  "                       [--allow-automated] [--env <name>] [--spec <openapi>] [--var k=v]\n" +
  "                       [--grep <re>] [--tag <name>] [--json] [--timeout <ms>]\n";

/**
 * `truspec approve [<dir>]` — ratify behavior changes: rewrite the contract to what the API does
 * now and record who approved it, and why, in the contract file itself.
 *
 * There is deliberately no approve-everything switch: every approval names a change id or a
 * request, and carries a reason.
 *
 * It refuses to run when it looks like an agent or a CI runner is driving it. That is a speed
 * bump, **not a security boundary** — an agent can pass `--allow-automated`, set an environment
 * variable, or edit the YAML directly. The control that binds is CI ratification: a change to a
 * contract file merges only when a code owner other than the author approves the pull request
 * (`truspec ratify`).
 */
export async function approveCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
  const d = resolveDeps(deps);

  const options = {
    id: { type: "string", multiple: true },
    request: { type: "string", multiple: true },
    reason: { type: "string" },
    by: { type: "string" },
    "allow-automated": { type: "boolean" },
    env: { type: "string", short: "e" },
    spec: { type: "string", short: "s" },
    var: { type: "string", multiple: true },
    grep: { type: "string", short: "g" },
    tag: { type: "string", multiple: true },
    timeout: { type: "string" },
    json: { type: "boolean" },
    insecure: { type: "boolean", short: "k" },
    proxy: { type: "string" },
    "no-proxy": { type: "string" },
    ca: { type: "string", multiple: true },
    "client-cert": { type: "string" },
    "client-key": { type: "string" },
    "client-key-passphrase": { type: "string" },
    "allow-host": { type: "string", multiple: true },
    "read-only": { type: "boolean" },
    "audit-log": { type: "string" },
  } as const;

  let values: {
    id?: string[];
    request?: string[];
    reason?: string;
    by?: string;
    "allow-automated"?: boolean;
    env?: string;
    spec?: string;
    var?: string[];
    grep?: string;
    tag?: string[];
    timeout?: string;
    json?: boolean;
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
  };
  let positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    d.stderr(argError(e, "approve", options, USAGE));
    return 2;
  }
  if (positionals.length > 1) {
    d.stderr(`Too many arguments: ${positionals.join(" ")}. Expected one directory.\n${USAGE}`);
    return 2;
  }

  if (looksAutomated(d.processEnv) && !values["allow-automated"]) {
    d.stderr(
      "Refusing to approve: this looks like an agent or CI environment (CLAUDECODE, TRUSPEC_AGENT, CI or GITHUB_ACTIONS is set).\n" +
        "Approving a behavior change is a human decision. This check is a speed bump, not a security boundary;\n" +
        "the binding control is the pull request, where a code owner other than the author must approve any change to a *.behavior.yaml file.\n" +
        "If a person is running this from such an environment, pass --allow-automated.\n",
    );
    return 2;
  }

  const built = buildRunOptions(d, values);
  if ("error" in built) {
    d.stderr(built.error);
    return 2;
  }

  let report: Awaited<ReturnType<typeof approveChanges>>;
  try {
    report = await approveChanges(positionals[0] ?? ".", {
      ...built.opts,
      ids: values.id,
      requests: values.request,
      reason: values.reason ?? "",
      by: values.by,
    });
  } catch (e) {
    const message = (e as Error).message;
    d.stderr(`Error: ${message}\n${/^approve needs/.test(message) ? USAGE : ""}`);
    // The engine's own validation (no reason, no selector) is a usage mistake; anything else —
    // a path that does not exist, a request that could not be sent — is a runtime failure.
    return /^approve needs/.test(message) ? 2 : 1;
  }

  emit(d, values.json ? JSON.stringify(report, null, 2) : formatApproveText(report));
  return report.ok ? 0 : 1;
}
