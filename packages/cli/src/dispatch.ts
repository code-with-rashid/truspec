import { approveCommand } from "./commands/approve";
import { codegenCommand } from "./commands/codegen";
import { contractCommand } from "./commands/contract";
import { coverageCommand } from "./commands/coverage";
import { diffCommand } from "./commands/diff";
import { driftCommand } from "./commands/drift";
import { docsCommand } from "./commands/docs";
import { envCommand } from "./commands/env";
import { genCommand } from "./commands/gen";
import { exportCommand } from "./commands/export";
import { importCommand } from "./commands/import";
import { initCommand } from "./commands/init";
import { lintCommand } from "./commands/lint";
import { mockCommand } from "./commands/mock";
import { ratifyCommand } from "./commands/ratify";
import { recordCommand } from "./commands/record";
import { runCommand } from "./commands/run";
import { serveCommand } from "./commands/serve";
import { statusCommand } from "./commands/status";
import { verifyCommand } from "./commands/verify";
import { closest } from "./args";

declare const __TRUSPEC_VERSION__: string | undefined;
const VERSION = typeof __TRUSPEC_VERSION__ === "string" ? __TRUSPEC_VERSION__ : "0.0.0";

export const HELP = `truspec ${VERSION} — local-first, spec-synced, agent-native API client

Usage:
  truspec init [<dir>] [--spec <openapi>] [--dir <requests>] [--base-url <url>] [--env <name>]
  truspec run <path> [--env <name>] [--spec <openapi>] [--var k=v] [--grep <re>] [--tag <name>]
                     [--bail] [--delay <ms>] [--watch]
                     [--data <file>] [--repeat <n>] [--json | --reporter <r>] [--output <file>] [--timeout <ms>]
  truspec drift --spec <openapi> [<dir>] [--live <baseUrl>] [--json]
  truspec coverage --spec <openapi> [<dir>] [--min <percent>] [--json]
  truspec contract --spec <openapi> [<dir>] [--env <name>] [--json]
  truspec record [<dir>] [--env <name>] [--runs <n>] [--strict] [--header <name>]
                         [--force --reason <text>] [--json] [--output <file>]
  truspec verify [<dir>] [--env <name>] [--format text|json|markdown|junit|sarif]
                         [--allow-additive] [--allow-unrecorded] [--hook] [--quiet] [--output <file>]
  truspec diff [<dir>] [--env <name>] [--format markdown|text|json|junit|sarif] [--output <file>]
  truspec approve [<dir>] (--id <change> | --request <file>) --reason <text> [--by <name>] [--json]
  truspec status [<dir>] [--json]
  truspec ratify --base <ref> --author <login> --approvals <a,b|@file> [--head <ref>]
                         [--agent-login <login>] [--codeowners <file>] [--teams <file>] [--json]
  truspec gen <openapi> --out <dir> [--base-url-var <name>]
  truspec env [<name>] [--diff <a> <b>] [--strict] [--json]
  truspec docs [<dir>] [--out <file>] [--lang <target>]
  truspec lint [<dir>] [--strict] [--json] [--disable <rule>] [--list-rules]
  truspec codegen <request> [--lang <target>] [--env <name>] [--with-secrets] [--list]
  truspec import <postman|bruno|insomnia|curl|har> <path|-> [--out <dir>] [--filter <substr>]
  truspec export postman [<dir>] [--name <text>] [--output <file>]
  truspec mock <openapi> [--port <n>] [--delay <ms>] [--validate]
  truspec serve [<dir>] [--port <n>] [--insecure] [--proxy <url>] [--no-proxy <list>]
  truspec --help
  truspec --version

Commands:
  init       Scaffold a runnable collection: a request, an environment, and a .gitignore.
  run        Run a request file or directory; non-zero exit on assertion failure.
  drift      Diff a collection against an OpenAPI spec (+ --live API probe); non-zero exit on drift.
  coverage   Report which spec operations have a tested request (--min to gate).
  contract   Run the collection and validate each response against the spec; non-zero exit on violation.
  record     Observe each request and write its behavior contract (*.behavior.yaml) beside it.
  verify     Re-run requests and compare with the recorded contracts; exit 1 on a behavior change.
  diff       Render the per-behavior diff as a PR comment (reports; never fails on a change).
  approve    Ratify a behavior change: update the contract and record who approved it, and why.
  status     Show what is under contract (reads files only; sends no request).
  ratify     Check a pull request's contract changes were approved by someone other than the author.
  gen        Scaffold a request stub per operation from an OpenAPI spec.
  env        List, inspect, or diff the workspace's environments (never prints secret values).
  docs       Render a collection as committable Markdown documentation.
  lint       Static checks over a collection (inline secrets, dead assertions, undeclared vars).
  codegen    Render a request as a runnable snippet (curl, Python, Go, …); --list for targets.
  import     Convert a Postman/Bruno/Insomnia collection, curl command, or HAR export.
  export     Render a collection back out as a Postman v2.1 collection.
  mock       Serve generated responses from an OpenAPI spec (local, offline).
  serve      Open the local web UI for a collection (executes requests server-side).
`;

/** Every dispatchable command name, in the order the help text lists them. */
export const COMMANDS = [
  "init",
  "run",
  "drift",
  "coverage",
  "contract",
  "record",
  "verify",
  "diff",
  "approve",
  "status",
  "ratify",
  "gen",
  "codegen",
  "lint",
  "docs",
  "env",
  "import",
  "export",
  "mock",
  "serve",
] as const;

/** Streams are injected so `main`'s own output — help, version, unknown command — is testable. */
export interface MainIo {
  stdout?: (s: string) => void;
  stderr?: (s: string) => void;
}

export async function main(argv: string[], io: MainIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((s: string) => void process.stdout.write(s));
  const stderr = io.stderr ?? ((s: string) => void process.stderr.write(s));
  const [command, ...rest] = argv;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    stdout(HELP);
    return 0;
  }
  if (command === "--version" || command === "-v") {
    stdout(`${VERSION}\n`);
    return 0;
  }

  switch (command) {
    case "init":
      return initCommand(rest);
    case "run":
      return runCommand(rest);
    case "drift":
      return driftCommand(rest);
    case "coverage":
      return coverageCommand(rest);
    case "contract":
      return contractCommand(rest);
    case "record":
      return recordCommand(rest);
    case "verify":
      return verifyCommand(rest);
    case "diff":
      return diffCommand(rest);
    case "approve":
      return approveCommand(rest);
    case "status":
      return statusCommand(rest);
    case "ratify":
      return ratifyCommand(rest);
    case "gen":
      return genCommand(rest);
    case "codegen":
      return codegenCommand(rest);
    case "lint":
      return lintCommand(rest);
    case "docs":
      return docsCommand(rest);
    case "env":
      return envCommand(rest);
    case "import":
      return importCommand(rest);
    case "export":
      return exportCommand(rest);
    case "mock":
      return mockCommand(rest);
    case "serve":
      return serveCommand(rest);
    default: {
      // The file format has suggested the key you meant since the parser learned to; a mistyped
      // command deserves the same courtesy rather than a wall of usage text to scan.
      const guess = closest(command, COMMANDS);
      const hint = guess === undefined ? "" : ` — did you mean 'truspec ${guess}'?`;
      stderr(`Unknown command: ${command}${hint}\n\n${HELP}`);
      return 2;
    }
  }
}
