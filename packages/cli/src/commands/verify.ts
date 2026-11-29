import { parseArgs } from "node:util";
import {
  VERIFY_FORMATS,
  type VerifyFormat,
  type VerifyReport,
  formatVerify,
  formatVerifyText,
  verifyBehavior,
} from "@truspec/core/behavior";
import { argError } from "../args";
import { type CommandDeps, emit, resolveDeps } from "./deps";
import { CLI_VERSION, buildRunOptions } from "../shared";

const USAGE =
  "Usage: truspec verify [<dir>] [--env <name>] [--spec <openapi>] [--var k=v] [--grep <re>] [--tag <name>]\n" +
  "                      [--format text|json|markdown|junit|sarif] [--json] [--output <file>]\n" +
  "                      [--allow-additive] [--allow-unrecorded] [--hook] [--quiet] [--timeout <ms>]\n";

export interface VerifyFlagValues {
  env?: string;
  spec?: string;
  var?: string[];
  grep?: string;
  tag?: string[];
  timeout?: string;
  format?: string;
  json?: boolean;
  output?: string;
  "allow-additive"?: boolean;
  "allow-unrecorded"?: boolean;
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

/** Resolve `--format` / `--json` into one format, or an error message (a usage mistake). */
export function resolveFormat(values: Pick<VerifyFlagValues, "format" | "json">, fallback: VerifyFormat, usage: string): { format: VerifyFormat } | { error: string } {
  if (values.format !== undefined && !(VERIFY_FORMATS as readonly string[]).includes(values.format)) {
    return { error: `Unknown --format "${values.format}". Known: ${VERIFY_FORMATS.join(", ")}.\n${usage}` };
  }
  if (values.json && values.format !== undefined && values.format !== "json") {
    return { error: `--json means --format json; it conflicts with --format ${values.format}. Give one.\n${usage}` };
  }
  return { format: values.json ? "json" : ((values.format as VerifyFormat | undefined) ?? fallback) };
}

/** Run the checks, returning the report or the message to print. Shared by `verify` and `diff`. */
export async function executeVerify(
  d: CommandDeps,
  values: VerifyFlagValues,
  target: string,
  extra: { allowUnrecorded?: boolean } = {},
): Promise<{ report: VerifyReport } | { error: string; code: number }> {
  const built = buildRunOptions(d, values);
  if ("error" in built) return { error: built.error, code: 2 };
  try {
    const report = await verifyBehavior(target, {
      ...built.opts,
      allowAdditive: values["allow-additive"],
      allowUnrecorded: values["allow-unrecorded"] || extra.allowUnrecorded,
    });
    // A gate that found nothing to check must not pass. `[].every()` is true; a mistyped path or an
    // uncommitted collection would otherwise be a green build that verified nothing.
    if (report.summary.requests === 0 && report.orphaned.length === 0) {
      return { error: `Error: no .tspec.yaml requests found under "${target}".\n`, code: 2 };
    }
    return { report };
  } catch (e) {
    return { error: `Error: ${(e as Error).message}\n`, code: 2 };
  }
}

/**
 * `truspec verify [<dir>]` — re-run each request and compare the response with its recorded
 * contract. Exit `0` match, `1` behavior changed (needs a human), `2` could not tell.
 */
export async function verifyCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
  const d = resolveDeps(deps);

  const options = {
    env: { type: "string", short: "e" },
    spec: { type: "string", short: "s" },
    var: { type: "string", multiple: true },
    grep: { type: "string", short: "g" },
    tag: { type: "string", multiple: true },
    timeout: { type: "string" },
    format: { type: "string", short: "f" },
    json: { type: "boolean" },
    output: { type: "string", short: "o" },
    "allow-additive": { type: "boolean" },
    "allow-unrecorded": { type: "boolean" },
    hook: { type: "boolean" },
    quiet: { type: "boolean", short: "q" },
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

  let values: VerifyFlagValues & { hook?: boolean; quiet?: boolean };
  let positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    d.stderr(argError(e, "verify", options, USAGE));
    return 2;
  }
  if (positionals.length > 1) {
    d.stderr(`Too many arguments: ${positionals.join(" ")}. Expected one directory.\n${USAGE}`);
    return 2;
  }
  const fmt = resolveFormat(values, "text", USAGE);
  if ("error" in fmt) {
    d.stderr(fmt.error);
    return 2;
  }
  const target = positionals[0] ?? ".";

  // Hook mode is for an agent harness (a Claude Code Stop/PostToolUse hook): speak only when the
  // behavior the agent just produced differs from the contract, on stderr with exit 2 — the
  // convention that feeds the message back to the agent. It must never block an agent for a reason
  // that is not a behavior change: a down network, an unrecorded new request, or no contract at all
  // are all silent exit 0.
  if (values.hook) {
    // A harness re-runs a Stop hook that blocked until it stops blocking; Claude Code marks the
    // re-run with `stop_hook_active`. Honouring it is what keeps an agent that cannot fix the
    // change from looping forever — the second pass says nothing and lets it stop.
    if (await stopHookActive(d)) return 0;
    const ran = await executeVerify(d, values, target, { allowUnrecorded: true });
    if ("error" in ran || ran.report.exitCode !== 1) return 0;
    d.stderr(formatVerifyText(ran.report));
    return 2;
  }

  const ran = await executeVerify(d, values, target);
  if ("error" in ran) {
    d.stderr(ran.error);
    return ran.code;
  }
  if (values.quiet && ran.report.exitCode === 0) return 0;
  emit(d, formatVerify(ran.report, fmt.format, CLI_VERSION), values.output);
  return ran.report.exitCode;
}

/** Does the hook payload on stdin say this is a re-run of a hook that already blocked once? */
async function stopHookActive(d: CommandDeps): Promise<boolean> {
  const read = d.hookInput ?? readStdinBriefly;
  try {
    const parsed: unknown = JSON.parse(await read());
    return typeof parsed === "object" && parsed !== null && (parsed as { stop_hook_active?: unknown }).stop_hook_active === true;
  } catch {
    return false; // no payload, or not JSON: an ordinary run
  }
}

/** Read piped stdin, but never wait on a terminal or a pipe nobody writes to. */
function readStdinBriefly(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let data = "";
    const done = (): void => {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", done);
      process.stdin.pause();
      resolve(data);
    };
    const onData = (chunk: Buffer | string): void => void (data += chunk.toString());
    const timer = setTimeout(done, 300);
    process.stdin.on("data", onData);
    process.stdin.once("end", done);
  });
}
