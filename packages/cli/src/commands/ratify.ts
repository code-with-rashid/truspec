import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { changedContracts, codeownersAtRef, formatRatifyText, ratify } from "@truspec/core/behavior";
import { argError } from "../args";
import { type CommandDeps, emit, resolveDeps } from "./deps";

const USAGE =
  "Usage: truspec ratify --base <ref> --author <login> --approvals <a,b | @file.json> [--head <ref>]\n" +
  "                      [--agent-login <login>] [--codeowners <file>] [--teams <file.json>] [--json]\n";

/** `--approvals` is a comma list of logins, or `@path.json` holding an array of logins (or `{login}` objects). */
function parseApprovals(raw: string, cwd: string): string[] {
  if (raw.startsWith("@")) {
    const data = JSON.parse(readFileSync(resolve(cwd, raw.slice(1)), "utf8")) as unknown;
    if (!Array.isArray(data)) throw new Error(`${raw.slice(1)} must hold a JSON array of logins`);
    return data.map((x) => {
      const login = typeof x === "string" ? x : (x as { login?: unknown; user?: { login?: unknown } })?.login ?? (x as { user?: { login?: unknown } })?.user?.login;
      if (typeof login !== "string") throw new Error(`${raw.slice(1)}: every entry must be a login string or an object with a "login"`);
      return login;
    });
  }
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * `truspec ratify` — decide whether a pull request's changes to behavior contracts have been
 * approved by someone who is allowed to approve them: not the author, not an agent or bot, and a
 * code owner of the file when CODEOWNERS names one. Deleting a contract counts as changing it.
 *
 * CODEOWNERS is read **from the base ref**, never from the head: a pull request that rewrote
 * CODEOWNERS to name its own author would otherwise approve itself. `--codeowners` overrides that
 * with a file the caller vouches for.
 *
 * Exit `0` ratified (or nothing to ratify), `1` not ratified, `2` usage or git error.
 */
export async function ratifyCommand(argv: string[], deps: Partial<CommandDeps> = {}): Promise<number> {
  const d = resolveDeps(deps);

  const options = {
    base: { type: "string" },
    head: { type: "string" },
    author: { type: "string" },
    approvals: { type: "string" },
    "agent-login": { type: "string", multiple: true },
    codeowners: { type: "string" },
    teams: { type: "string" },
    json: { type: "boolean" },
  } as const;

  let values: {
    base?: string;
    head?: string;
    author?: string;
    approvals?: string;
    "agent-login"?: string[];
    codeowners?: string;
    teams?: string;
    json?: boolean;
  };
  try {
    values = parseArgs({ args: argv, allowPositionals: false, options }).values;
  } catch (e) {
    d.stderr(argError(e, "ratify", options, USAGE));
    return 2;
  }
  if (!values.base || !values.author || values.approvals === undefined) {
    d.stderr(`--base, --author and --approvals are required.\n${USAGE}`);
    return 2;
  }

  try {
    const approvals = parseApprovals(values.approvals, d.cwd);
    const teams = values.teams ? (JSON.parse(readFileSync(resolve(d.cwd, values.teams), "utf8")) as Record<string, string[]>) : undefined;
    const codeowners = values.codeowners ? readFileSync(resolve(d.cwd, values.codeowners), "utf8") : codeownersAtRef(d.cwd, values.base);
    const changed = changedContracts(d.cwd, values.base, values.head ?? "HEAD");
    const result = ratify({
      changed,
      author: values.author,
      approvals,
      agentLogins: values["agent-login"],
      codeowners,
      teams,
    });
    emit(d, values.json ? JSON.stringify(result, null, 2) : formatRatifyText(result));
    return result.ok ? 0 : 1;
  } catch (e) {
    d.stderr(`Error: ${(e as Error).message}\n`);
    return 2;
  }
}
