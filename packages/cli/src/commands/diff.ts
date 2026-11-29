import { parseArgs } from "node:util";
import { formatVerify } from "@truspec/core/behavior";
import { argError } from "../args";
import { type CommandDeps, emit, resolveDeps } from "./deps";
import { CLI_VERSION } from "../shared";
import { type VerifyFlagValues, executeVerify, resolveFormat } from "./verify";

const USAGE =
  "Usage: truspec diff [<dir>] [--env <name>] [--spec <openapi>] [--var k=v] [--grep <re>] [--tag <name>]\n" +
  "                    [--format markdown|text|json|junit|sarif] [--json] [--output <file>]\n" +
  "                    [--allow-additive] [--allow-unrecorded] [--timeout <ms>]\n";

/**
 * `truspec diff [<dir>]` — render the per-behavior diff (a Markdown PR comment by default).
 *
 * It runs the same comparison as `verify` but it **reports, it does not gate**: a behavior change
 * is the thing it exists to show, so it exits `0` when behavior changed. Only a failure to compare
 * at all (exit `2`) fails the step, so the comment step of a pipeline can never be the reason a
 * build is red; the `verify` step beside it is the gate.
 */
export async function diffCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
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

  let values: VerifyFlagValues;
  let positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    d.stderr(argError(e, "diff", options, USAGE));
    return 2;
  }
  if (positionals.length > 1) {
    d.stderr(`Too many arguments: ${positionals.join(" ")}. Expected one directory.\n${USAGE}`);
    return 2;
  }
  const fmt = resolveFormat(values, "markdown", USAGE);
  if ("error" in fmt) {
    d.stderr(fmt.error);
    return 2;
  }

  const ran = await executeVerify(d, values, positionals[0] ?? ".");
  if ("error" in ran) {
    d.stderr(ran.error);
    return ran.code;
  }
  emit(d, formatVerify(ran.report, fmt.format, CLI_VERSION), values.output);
  return ran.report.exitCode === 2 ? 2 : 0;
}
