import { parseArgs } from "node:util";
import { formatRecordText, recordBehavior } from "@truspec/core/behavior";
import { argError } from "../args";
import { type CommandDeps, emit, num, resolveDeps } from "./deps";
import { buildRunOptions } from "../shared";

const USAGE =
  "Usage: truspec record [<dir>] [--env <name>] [--spec <openapi>] [--var k=v] [--grep <re>] [--tag <name>]\n" +
  "                      [--runs <n>] [--strict] [--header <name>] [--force --reason <text> [--by <name>]]\n" +
  "                      [--json] [--output <file>] [--timeout <ms>]\n";

/**
 * `truspec record [<dir>]` — observe each request and write its behavior contract
 * (`<name>.behavior.yaml`) beside it. Never overwrites an existing contract without `--force`.
 */
export async function recordCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
  const d = resolveDeps(deps);

  const options = {
    env: { type: "string", short: "e" },
    spec: { type: "string", short: "s" },
    var: { type: "string", multiple: true },
    grep: { type: "string", short: "g" },
    tag: { type: "string", multiple: true },
    timeout: { type: "string" },
    runs: { type: "string" },
    strict: { type: "boolean" },
    header: { type: "string", multiple: true },
    force: { type: "boolean" },
    reason: { type: "string" },
    by: { type: "string" },
    json: { type: "boolean" },
    output: { type: "string", short: "o" },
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
    env?: string;
    spec?: string;
    var?: string[];
    grep?: string;
    tag?: string[];
    timeout?: string;
    runs?: string;
    strict?: boolean;
    header?: string[];
    force?: boolean;
    reason?: string;
    by?: string;
    json?: boolean;
    output?: string;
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
    d.stderr(argError(e, "record", options, USAGE));
    return 2;
  }
  if (positionals.length > 1) {
    d.stderr(`Too many arguments: ${positionals.join(" ")}. Expected one directory.\n${USAGE}`);
    return 2;
  }

  const runs = values.runs === undefined ? undefined : num(values.runs);
  if (values.runs !== undefined && (runs === undefined || !Number.isInteger(runs) || runs < 1)) {
    d.stderr(`Invalid --runs "${values.runs}" — expected a whole number of at least 1.\n${USAGE}`);
    return 2;
  }
  if (values.force && !values.reason?.trim()) {
    d.stderr(`--force re-baselines an existing contract, which is a ratification: pass --reason.\n${USAGE}`);
    return 2;
  }
  if (values.reason && !values.force) {
    d.stderr(`--reason only applies with --force.\n${USAGE}`);
    return 2;
  }

  const built = buildRunOptions(d, values);
  if ("error" in built) {
    d.stderr(built.error);
    return built.error.startsWith("Invalid --var") ? 2 : 1;
  }

  const target = positionals[0] ?? ".";
  let report: Awaited<ReturnType<typeof recordBehavior>>;
  try {
    report = await recordBehavior(target, {
      ...built.opts,
      runs,
      strict: values.strict,
      headers: values.header,
      force: values.force,
      reason: values.reason,
      by: values.by,
    });
  } catch (e) {
    d.stderr(`Error: ${(e as Error).message}\n`);
    return 1;
  }

  // Recording nothing from an empty directory is a failure, not a success: a CI step that "records"
  // zero contracts because the path was wrong would otherwise go green.
  if (report.recorded.length + report.skipped.length + report.errors.length === 0) {
    d.stderr(`Error: no .tspec.yaml requests found under "${target}".\n`);
    return 1;
  }

  emit(d, values.json ? JSON.stringify(report, null, 2) : formatRecordText(report), values.output);
  return report.ok ? 0 : 1;
}
