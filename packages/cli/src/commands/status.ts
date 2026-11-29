import { parseArgs } from "node:util";
import { behaviorStatus, formatStatusText } from "@truspec/core/behavior";
import { argError } from "../args";
import { type CommandDeps, emit, resolveDeps } from "./deps";

const USAGE = "Usage: truspec status [<dir>] [--json]\n";

/**
 * `truspec status [<dir>]` — what is under contract. Reads files only; no request is sent.
 * Exits `1` when a contract file is invalid or has no request left (something to fix), else `0`.
 */
export async function statusCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
  const d = resolveDeps(deps);

  const options = {
    json: { type: "boolean" },
  } as const;

  let values: { json?: boolean };
  let positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    d.stderr(argError(e, "status", options, USAGE));
    return 2;
  }
  if (positionals.length > 1) {
    d.stderr(`Too many arguments: ${positionals.join(" ")}. Expected one directory.\n${USAGE}`);
    return 2;
  }

  let status: ReturnType<typeof behaviorStatus>;
  try {
    status = behaviorStatus(positionals[0] ?? ".", { cwd: d.cwd });
  } catch (e) {
    d.stderr(`Error: ${(e as Error).message}\n`);
    return 1;
  }
  emit(d, values.json ? JSON.stringify(status, null, 2) : formatStatusText(status));
  return status.orphaned.length > 0 || status.contracts.some((c) => c.invalid) ? 1 : 0;
}
