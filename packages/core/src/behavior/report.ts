import type { ApproveReport, BehaviorStatus, RecordReport, RequestVerdict, VerifyReport } from "./engine";
import type { Change } from "./compare";
import { redactTokens } from "./scrub";

/** Hidden marker so a CI step can find and update its own PR comment instead of adding another. */
export const REPORT_MARKER = "<!-- truspec-behavior-report -->";

const live = (changes: Change[]): Change[] => changes.filter((c) => !c.waived);

function describeChange(c: Change): string {
  const arrow = c.was !== undefined || c.now !== undefined ? `  (${c.was ?? "—"} → ${c.now ?? "—"})` : "";
  return `${c.severity.padEnd(8)} ${c.kind}${c.path ? `  ${c.path}` : ""}${arrow}  [${c.id}]`;
}

// ───────────────────────────── text ─────────────────────────────

export function formatVerifyText(r: VerifyReport): string {
  const lines: string[] = [];
  for (const v of r.requests) {
    const mark = v.status === "match" ? "✓ match    " : v.status === "unrecorded" ? "? new      " : v.status === "error" ? "! error    " : "✗ changed  ";
    lines.push(`${mark} ${v.request}${v.assertionsFailed ? `  (${v.assertionsFailed} assertion${v.assertionsFailed === 1 ? "" : "s"} failed)` : ""}`);
    if (v.error) lines.push(`    ${redactTokens(v.error)}`);
    for (const c of v.changes) lines.push(`    ${c.waived ? "waived   " : ""}${describeChange(c)}${c.kind === "unrecorded" ? `  — ${c.message}` : ""}`);
  }
  for (const o of r.orphaned) lines.push(`✗ orphaned  ${o.behaviorFile}\n    ${describeChange(o.change)}  — ${o.change.message}`);

  const s = r.summary;
  lines.push("");
  if (r.exitCode === 0) {
    lines.push(`Behavior matches the contract: ${s.match} of ${s.requests} request${s.requests === 1 ? "" : "s"}${s.unverified ? `, ${s.unverified} path${s.unverified === 1 ? "" : "s"} unverified (empty arrays)` : ""}.`);
  } else if (r.exitCode === 1) {
    const parts = [
      s.changed ? `${s.changed} changed` : "",
      s.unrecorded && r.requests.some((v) => v.status === "unrecorded" && live(v.changes).length > 0) ? `${s.unrecorded} unrecorded` : "",
      s.orphaned ? `${s.orphaned} orphaned` : "",
      s.assertionsFailed ? `${s.assertionsFailed} assertion failure${s.assertionsFailed === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    lines.push(`Behavior needs ratification: ${parts.join(", ")} (${s.breaking} breaking, ${s.additive} additive).`);
    lines.push('Review the diff, then: truspec approve --request <file> --reason "<why>"');
  } else {
    lines.push(`Could not verify: ${s.errors} request${s.errors === 1 ? "" : "s"} failed before a response could be compared (exit 2).`);
  }
  if (r.missingSecrets.length > 0) lines.push(`Missing secrets: ${r.missingSecrets.join(", ")}`);
  return `${lines.join("\n")}\n`;
}

export function formatRecordText(r: RecordReport): string {
  const lines: string[] = [];
  for (const e of r.recorded) lines.push(`✓ recorded  ${e.request}  → ${e.behaviorFile}  (HTTP ${e.status}, ${e.kind}, ${e.paths} path${e.paths === 1 ? "" : "s"}${e.replaced ? ", replaced" : ""})`);
  for (const e of r.skipped) lines.push(`- skipped   ${e.request}  (${e.reason})`);
  for (const e of r.errors) lines.push(`✗ error     ${e.request}\n    ${redactTokens(e.error)}`);
  for (const w of r.warnings) lines.push(`! ${w}`);
  lines.push("");
  lines.push(`Recorded ${r.recorded.length} contract${r.recorded.length === 1 ? "" : "s"} from ${r.runs} run${r.runs === 1 ? "" : "s"} each${r.skipped.length ? `, skipped ${r.skipped.length}` : ""}${r.errors.length ? `, ${r.errors.length} error${r.errors.length === 1 ? "" : "s"}` : ""}.`);
  if (r.recorded.length > 0) lines.push("Commit the *.behavior.yaml files; they are the contract.");
  return `${lines.join("\n")}\n`;
}

export function formatApproveText(r: ApproveReport): string {
  const lines: string[] = [];
  for (const a of r.approved) {
    lines.push(`✓ ratified  ${a.request}`);
    for (const c of a.changes) lines.push(`    ${c.message}  [${c.id}]`);
  }
  for (const d of r.deleted) lines.push(`✓ removed   ${d}`);
  for (const id of r.notFound) lines.push(`✗ not found ${id}  (run \`truspec verify\` to list current change ids)`);
  for (const e of r.errors) lines.push(`✗ error     ${e.request}\n    ${redactTokens(e.error)}`);
  lines.push("");
  lines.push(r.ok ? "Ratified. Commit the updated *.behavior.yaml files; the PR review is the approval." : "Some changes were not ratified.");
  return `${lines.join("\n")}\n`;
}

export function formatStatusText(s: BehaviorStatus): string {
  const lines = [`${s.withContract} of ${s.requests} request${s.requests === 1 ? "" : "s"} under contract (${s.coverage}%).`];
  for (const c of s.contracts) {
    const last = c.lastRatified ? `  last ratified by ${c.lastRatified.by} on ${c.lastRatified.at.slice(0, 10)}: ${c.lastRatified.reason}` : "";
    lines.push(`  ✓ ${c.request}${c.invalid ? `  INVALID: ${c.invalid.split("\n")[0]}` : `  (${c.paths} paths, ${c.ratifications} ratification${c.ratifications === 1 ? "" : "s"})${last}`}`);
  }
  for (const u of s.unrecorded) lines.push(`  - ${u}  (no contract; run \`truspec record\`)`);
  for (const o of s.orphaned) lines.push(`  ✗ ${o}  (orphaned)`);
  return `${lines.join("\n")}\n`;
}

// ───────────────────────────── markdown (PR comment) ─────────────────────────────

const cell = (s: string | undefined): string => (s === undefined ? "" : `\`${s.replace(/`/g, "'").replace(/\|/g, "\\|")}\``);

function mdRequest(v: RequestVerdict): string {
  const rows = v.changes.map(
    (c) => `| ${c.severity}${c.waived ? " (waived)" : ""} | ${c.kind} | ${cell(c.path) || ""} | ${cell(c.was)} | ${cell(c.now)} | \`${c.id}\` |`,
  );
  return [`#### \`${v.request}\``, "", "| Severity | Change | Path | Was | Now | Id |", "|---|---|---|---|---|---|", ...rows, ""].join("\n");
}

/** A PR comment: the per-behavior diff a human reviews before ratifying. */
export function formatVerifyMarkdown(r: VerifyReport): string {
  const s = r.summary;
  const out: string[] = [REPORT_MARKER];
  if (r.exitCode === 0) {
    out.push("### ✅ TruSpec behavior contract: no behavior changes", "", `${s.match} of ${s.requests} request${s.requests === 1 ? "" : "s"} match their recorded contract.`);
  } else if (r.exitCode === 2) {
    out.push("### ⚠️ TruSpec behavior contract: could not verify", "", `${s.errors} request${s.errors === 1 ? "" : "s"} failed before a response could be compared. This is an infrastructure problem, not a behavior change.`);
    for (const v of r.requests.filter((x) => x.status === "error")) out.push(`- \`${v.request}\`: ${redactTokens(v.error ?? "error")}`);
  } else {
    const n = s.breaking + s.additive;
    out.push(`### 🔎 TruSpec behavior contract: ${n || s.unrecorded + s.orphaned} change${(n || s.unrecorded + s.orphaned) === 1 ? "" : "s"} need${(n || s.unrecorded + s.orphaned) === 1 ? "s" : ""} a human decision`, "", `${s.breaking} breaking, ${s.additive} additive${s.unrecorded ? `, ${s.unrecorded} unrecorded` : ""}${s.orphaned ? `, ${s.orphaned} orphaned` : ""}. A change merges only when a code owner of the contract approves it.`, "");
    for (const v of r.requests.filter((x) => x.changes.some((c) => !c.waived))) out.push(mdRequest({ ...v, changes: live(v.changes) }));
    for (const o of r.orphaned) out.push(`#### \`${o.behaviorFile}\``, "", `Orphaned: ${o.change.message} (\`${o.change.id}\`).`, "");
    for (const v of r.requests.filter((x) => x.assertionsFailed)) out.push(`- \`${v.request}\`: ${v.assertionsFailed} request assertion(s) failed`);
    const broken = r.requests.filter((x) => x.status === "error");
    if (broken.length > 0) {
      out.push("", `**${broken.length} request${broken.length === 1 ? "" : "s"} could not be verified** (infrastructure, not a behavior change):`);
      for (const v of broken) out.push(`- \`${v.request}\`: ${redactTokens(v.error ?? "error")}`);
    }
    out.push("", "<details><summary>How to ratify</summary>", "", "```", 'truspec approve --request <request file> --reason "<why this change is intended>"', "git add '*.behavior.yaml' && git commit", "```", "", "Changing a contract file in the same PR as the code is the ratification; the reviewer sees exactly what behavior moved.", "", "</details>");
  }
  if (s.unverified > 0) out.push("", `_${s.unverified} contract path${s.unverified === 1 ? "" : "s"} could not be checked because the response had no elements to inspect._`);
  return `${out.join("\n")}\n`;
}

// ───────────────────────────── machine formats ─────────────────────────────

const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function verifyToJunit(r: VerifyReport): string {
  const cases: string[] = [];
  for (const v of r.requests) {
    const open = `<testcase classname="truspec.behavior" name="${xml(v.request)}">`;
    if (v.status === "match" && !v.assertionsFailed) cases.push(`${open}</testcase>`);
    else if (v.status === "error") cases.push(`${open}<error message="${xml(redactTokens(v.error ?? "error"))}"/></testcase>`);
    else {
      const body = [...live(v.changes).map(describeChange), ...(v.assertionsFailed ? [`${v.assertionsFailed} assertion(s) failed`] : [])].join("\n");
      cases.push(`${open}<failure message="${xml(v.status === "unrecorded" ? "no contract recorded" : "behavior changed")}">${xml(body)}</failure></testcase>`);
    }
  }
  for (const o of r.orphaned) cases.push(`<testcase classname="truspec.behavior" name="${xml(o.behaviorFile)}"><failure message="orphaned contract">${xml(o.change.message)}</failure></testcase>`);
  const failures = cases.filter((c) => c.includes("<failure")).length;
  const errors = cases.filter((c) => c.includes("<error")).length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n<testsuite name="truspec-behavior" tests="${cases.length}" failures="${failures}" errors="${errors}">\n${cases.join("\n")}\n</testsuite>\n</testsuites>\n`;
}

export function verifyToSarif(r: VerifyReport, version = "0.0.0"): string {
  const results: unknown[] = [];
  const rules = new Map<string, { id: string; shortDescription: { text: string } }>();
  const addRule = (id: string, text: string): void => void rules.set(id, { id, shortDescription: { text } });
  const loc = (uri: string): unknown => [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }];

  for (const v of r.requests) {
    if (v.status === "error") {
      addRule("tspec/error", "A request failed before its behavior could be compared");
      results.push({ ruleId: "tspec/error", level: "error", message: { text: redactTokens(v.error ?? "error") }, locations: loc(v.request) });
    }
    for (const c of live(v.changes)) {
      const id = `tspec/${c.kind}`;
      addRule(id, `Behavior change: ${c.kind}`);
      results.push({
        ruleId: id,
        level: c.severity === "breaking" ? "error" : "warning",
        message: { text: `${c.message}${c.was !== undefined || c.now !== undefined ? ` (${c.was ?? "—"} → ${c.now ?? "—"})` : ""}` },
        locations: loc(c.kind === "unrecorded" ? v.request : v.behaviorFile),
        partialFingerprints: { "truspecChangeId/v1": c.id },
      });
    }
  }
  for (const o of r.orphaned) {
    addRule("tspec/orphaned", "A contract exists for a request that is gone");
    results.push({ ruleId: "tspec/orphaned", level: "error", message: { text: o.change.message }, locations: loc(o.behaviorFile), partialFingerprints: { "truspecChangeId/v1": o.change.id } });
  }
  return `${JSON.stringify(
    {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [{ tool: { driver: { name: "TruSpec", version, informationUri: "https://code-with-rashid.github.io/truspec/", rules: [...rules.values()] } }, results }],
    },
    null,
    2,
  )}\n`;
}

export const VERIFY_FORMATS = ["text", "json", "markdown", "junit", "sarif"] as const;
export type VerifyFormat = (typeof VERIFY_FORMATS)[number];

export function formatVerify(r: VerifyReport, format: VerifyFormat, version?: string): string {
  switch (format) {
    case "json":
      return `${JSON.stringify(r, null, 2)}\n`;
    case "markdown":
      return formatVerifyMarkdown(r);
    case "junit":
      return verifyToJunit(r);
    case "sarif":
      return verifyToSarif(r, version);
    default:
      return formatVerifyText(r);
  }
}
