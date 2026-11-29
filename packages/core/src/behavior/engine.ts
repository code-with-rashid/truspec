import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, relative, resolve } from "node:path";
import { parse } from "../format";
import type { RunResult } from "../runner";
import {
  type WorkspaceRunOptions,
  type WorkspaceRunResult,
  discoverRequests,
  runPath,
  toPosixPath,
  walkDirSafe,
} from "../workspace";
import {
  type Change,
  type ChangeKind,
  type ObservedResponse,
  changeId,
  compareBehavior,
  mediaType,
  parseBody,
  sha256,
} from "./compare";
import { type InferOptions, inferRules, observe, orderedPaths, ruleFor, sortRules } from "./infer";
import { isUnder } from "./infer";
import { type BehaviorFile, type PathRule, levelOf } from "./schema";
import { isCommittable } from "./scrub";
import {
  BEHAVIOR_SUFFIX,
  behaviorPathFor,
  deleteBehavior,
  newBehaviorFile,
  readBehavior,
  requestPathFor,
  withRatification,
  writeBehavior,
} from "./store";

export type BehaviorRunOptions = Pick<
  WorkspaceRunOptions,
  "env" | "vars" | "fetch" | "now" | "timeoutMs" | "cwd" | "processEnv" | "spec" | "grep" | "tags" | "delayMs" | "sleep" | "cookies"
>;

const posixRel = (cwd: string, abs: string): string => toPosixPath(relative(cwd, abs));

/** Who is approving: an explicit name, `TRUSPEC_APPROVER`, git's `user.name`, then the OS user. */
export function resolveApprover(cwd: string, env: NodeJS.ProcessEnv = process.env, explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  if (env.TRUSPEC_APPROVER?.trim()) return env.TRUSPEC_APPROVER.trim();
  try {
    const name = execFileSync("git", ["config", "user.name"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (name) return name;
  } catch {
    /* no git, or no user.name */
  }
  return userInfo().username;
}

function toObserved(r: RunResult): ObservedResponse | undefined {
  if (!r.response) return undefined;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.response.headers)) headers[k.toLowerCase()] = v;
  return { status: r.response.status, headers, bodyText: r.response.bodyText, binary: r.response.binary };
}

function requestOperation(file: string): string | undefined {
  try {
    const req = parse.request.parse(readFileSync(file, "utf8"));
    return req.spec?.operation ?? req.spec?.operationId;
  } catch {
    return undefined;
  }
}

/** Why a run result cannot be compared with a contract (an infrastructure problem, not a finding). */
function infraError(r: RunResult): string | undefined {
  if (r.missingVars && r.missingVars.length > 0) return `unresolved variables: ${r.missingVars.join(", ")}`;
  if (r.error && !r.response) return r.error;
  if (!r.response) return "no response";
  return undefined;
}

/** Build the response section of a contract from observations. */
function buildResponse(
  observations: ObservedResponse[],
  opts: { strict?: boolean; headers?: string[]; warn: (m: string) => void },
): { ok: true; response: BehaviorFile["response"] } | { ok: false; error: string } {
  const first = observations[0] as ObservedResponse;
  if (!observations.every((o) => o.status === first.status)) {
    return { ok: false, error: `unstable status across runs (${[...new Set(observations.map((o) => o.status))].join(", ")}); not recorded` };
  }
  const parsed = observations.map((o) => parseBody(o));
  if (!parsed.every((p) => p.kind === parsed[0]?.kind)) {
    return { ok: false, error: `unstable body kind across runs (${[...new Set(parsed.map((p) => p.kind))].join(", ")}); not recorded` };
  }
  const kind = (parsed[0] as { kind: BehaviorFile["response"]["kind"] }).kind;
  const types = new Set(observations.map((o) => mediaType(o.headers["content-type"])));
  const contentType = types.size === 1 ? [...types][0] : undefined;
  if (types.size > 1) opts.warn("content type differed between runs, so it was not pinned");

  const response: BehaviorFile["response"] = { status: first.status, ...(contentType ? { contentType } : {}), kind };

  const inferOpts: InferOptions = { strict: opts.strict, warn: opts.warn };
  if (kind === "json") {
    response.body = inferRules(observe(parsed.map((p) => p.json)), inferOpts);
  } else if (kind === "text" && opts.strict) {
    const hashes = new Set(observations.map((o) => sha256(o.bodyText)));
    if (hashes.size === 1) response.bodySha256 = [...hashes][0] as string;
  }

  for (const name of opts.headers ?? []) {
    const key = name.toLowerCase();
    const vals = new Set(observations.map((o) => o.headers[key]));
    const v = [...vals][0];
    if (vals.size !== 1 || v === undefined) {
      opts.warn(`header ${key} was absent or varied between runs, so it was not pinned`);
    } else if (!isCommittable(v)) {
      opts.warn(`header ${key} looks like a secret, so it was not pinned`);
    } else {
      response.headers = { ...(response.headers ?? {}), [key]: v };
    }
  }
  return { ok: true, response };
}

// ───────────────────────────── record ─────────────────────────────

export interface RecordOptions extends BehaviorRunOptions {
  /** How many times each request is observed. Two or more lets TruSpec see what varies. */
  runs?: number;
  /** Pin primitive values that were identical on every run at `exact` level. */
  strict?: boolean;
  /** Response headers to pin by name (lower-case). Content type is always recorded. */
  headers?: string[];
  /** Re-record a request that already has a contract. Needs `reason`; it is a ratification. */
  force?: boolean;
  reason?: string;
  by?: string;
}

export interface RecordedEntry {
  request: string;
  behaviorFile: string;
  status: number;
  kind: string;
  paths: number;
  replaced?: boolean;
}

export interface RecordReport {
  ok: boolean;
  runs: number;
  recorded: RecordedEntry[];
  skipped: Array<{ request: string; behaviorFile: string; reason: string }>;
  errors: Array<{ request: string; error: string }>;
  warnings: string[];
}

/** Carry a human's decisions across a re-record: `ignore` switches and `exact` pins. */
function carryOver(previous: BehaviorFile, next: Record<string, PathRule>): void {
  for (const [path, old] of Object.entries(previous.response.body ?? {})) {
    const cur = next[path];
    if (!cur) continue;
    const level = levelOf(old);
    if (level === "ignore") cur.level = "ignore";
    else if (level === "exact" && old.value !== undefined && cur.value !== undefined && isCommittable(cur.value)) cur.level = "exact";
  }
}

export async function recordBehavior(target: string, opts: RecordOptions = {}): Promise<RecordReport> {
  const cwd = opts.cwd ?? process.cwd();
  const runs = Math.max(1, Math.floor(opts.runs ?? 2));
  if (opts.force && !opts.reason?.trim()) {
    throw new Error("--force re-baselines an existing contract, which is a ratification: pass --reason");
  }

  const result = await runPath(target, { ...opts, cwd, repeat: runs > 1 ? runs : undefined });
  const report: RecordReport = { ok: true, runs, recorded: [], skipped: [], errors: [], warnings: [] };
  const groups = groupByFile(result);

  for (const { file, results } of groups) {
    const request = posixRel(cwd, file);
    const behaviorAbs = behaviorPathFor(file);
    const behaviorRel = posixRel(cwd, behaviorAbs);
    const exists = existsSync(behaviorAbs);
    if (exists && !opts.force) {
      report.skipped.push({ request, behaviorFile: behaviorRel, reason: "already has a contract (use `truspec approve` to change it)" });
      continue;
    }

    const failed = results.map(infraError).find((e) => e !== undefined);
    if (failed) {
      report.errors.push({ request, error: failed });
      continue;
    }
    const observations = results.map((r) => toObserved(r) as ObservedResponse);
    const warn = (m: string): void => void report.warnings.push(`${request}: ${m}`);
    const built = buildResponse(observations, { strict: opts.strict, headers: opts.headers, warn });
    if (!built.ok) {
      report.errors.push({ request, error: built.error });
      continue;
    }
    if (built.response.status >= 400) warn(`recorded an error response (HTTP ${built.response.status}); is that the behavior you want to lock in?`);

    const previous = exists ? readBehavior(behaviorAbs) : undefined;
    if (previous?.ok && built.response.body) carryOver(previous.file, built.response.body);

    let file_ = newBehaviorFile(basename(file), runs, built.response, requestOperation(file));
    if (previous?.ok) {
      file_ = { ...file_, ...(previous.file.ratified ? { ratified: previous.file.ratified } : {}) };
      file_ = withRatification(file_, {
        id: "re-record",
        by: resolveApprover(cwd, opts.processEnv ?? process.env, opts.by),
        at: new Date().toISOString(),
        reason: (opts.reason as string).trim(),
        changes: [`re-recorded from ${runs} run${runs === 1 ? "" : "s"}`],
      });
    }
    try {
      writeBehavior(behaviorAbs, file_);
    } catch (e) {
      report.errors.push({ request, error: (e as Error).message });
      continue;
    }
    report.recorded.push({
      request,
      behaviorFile: behaviorRel,
      status: built.response.status,
      kind: built.response.kind,
      paths: Object.keys(built.response.body ?? {}).length,
      ...(exists ? { replaced: true } : {}),
    });
  }

  for (const p of result.parseErrors ?? []) report.errors.push({ request: posixRel(cwd, p.file), error: p.error });
  report.ok = report.errors.length === 0;
  return report;
}

/** Collapse the (possibly repeated) run results into one list per request file, in run order. */
function groupByFile(result: WorkspaceRunResult): Array<{ file: string; results: RunResult[] }> {
  const map = new Map<string, RunResult[]>();
  for (const r of result.results) {
    const f = r.filePath ?? r.name;
    map.set(f, [...(map.get(f) ?? []), r]);
  }
  return [...map.entries()].map(([file, results]) => ({ file, results }));
}

// ───────────────────────────── verify ─────────────────────────────

export interface VerifyOptions extends BehaviorRunOptions {
  /** A new field in a response does not fail the gate (it is still reported). */
  allowAdditive?: boolean;
  /** A request with no contract yet does not fail the gate. */
  allowUnrecorded?: boolean;
}

export type VerdictStatus = "match" | "changed" | "unrecorded" | "error";

export interface RequestVerdict {
  name: string;
  request: string;
  behaviorFile: string;
  status: VerdictStatus;
  changes: Change[];
  /** Contract paths this response gave no evidence about (an empty array hides its elements). */
  unverified: string[];
  assertionsFailed?: number;
  error?: string;
}

export interface VerifyReport {
  /** `0` matches, `1` behavior changed, `2` could not tell (infrastructure). */
  exitCode: 0 | 1 | 2;
  ok: boolean;
  requests: RequestVerdict[];
  orphaned: Array<{ behaviorFile: string; change: Change }>;
  summary: {
    requests: number;
    match: number;
    changed: number;
    unrecorded: number;
    errors: number;
    orphaned: number;
    changes: number;
    breaking: number;
    additive: number;
    unverified: number;
    assertionsFailed: number;
  };
  missingSecrets: string[];
}

interface Internal {
  verdict: RequestVerdict;
  file: string;
  behaviorAbs: string;
  observed?: ObservedResponse;
  contract?: BehaviorFile;
}

/** Behavior files under `dir` whose request file no longer exists. */
function findOrphans(dir: string): string[] {
  const out: string[] = [];
  walkDirSafe(dir, (full, name) => {
    if (name.endsWith(BEHAVIOR_SUFFIX) && !existsSync(requestPathFor(full))) out.push(full);
  });
  return out.sort();
}

async function verifyInternal(
  target: string,
  opts: VerifyOptions,
): Promise<{ items: Internal[]; orphans: Array<{ abs: string; change: Change }>; result: WorkspaceRunResult }> {
  const cwd = opts.cwd ?? process.cwd();
  const abs = resolve(cwd, target);
  const result = await runPath(target, { ...opts, cwd });
  const items: Internal[] = [];

  for (const r of result.results) {
    const file = r.filePath ?? "";
    const behaviorAbs = behaviorPathFor(file);
    const request = posixRel(cwd, file);
    const behaviorFile = posixRel(cwd, behaviorAbs);
    const base = { name: r.name, request, behaviorFile, changes: [] as Change[], unverified: [] as string[] };
    const failedAssertions = r.assertions.filter((a) => !a.ok).length;
    const assertionsFailed = failedAssertions > 0 ? { assertionsFailed: failedAssertions } : {};

    const infra = infraError(r);
    if (infra) {
      items.push({ file, behaviorAbs, verdict: { ...base, status: "error", error: infra } });
      continue;
    }
    const observed = toObserved(r) as ObservedResponse;

    if (!existsSync(behaviorAbs)) {
      const change: Change = {
        id: changeId(request, "unrecorded", ""),
        kind: "unrecorded",
        severity: "additive",
        path: "",
        message: "no contract recorded for this request yet",
        ...(opts.allowUnrecorded ? { waived: true } : {}),
      };
      items.push({ file, behaviorAbs, observed, verdict: { ...base, status: "unrecorded", changes: [change], ...assertionsFailed } });
      continue;
    }
    const read = readBehavior(behaviorAbs);
    if (!read.ok) {
      items.push({ file, behaviorAbs, verdict: { ...base, status: "error", error: `${behaviorFile}: ${read.error}` } });
      continue;
    }
    const cmp = compareBehavior(read.file, observed, request);
    const changes = cmp.changes.map((c) => (opts.allowAdditive && c.severity === "additive" ? { ...c, waived: true } : c));
    const failing = changes.filter((c) => !c.waived).length > 0;
    items.push({
      file,
      behaviorAbs,
      observed,
      contract: read.file,
      verdict: { ...base, status: failing ? "changed" : "match", changes, unverified: cmp.unverified, ...assertionsFailed },
    });
  }

  for (const p of result.parseErrors ?? []) {
    items.push({
      file: p.file,
      behaviorAbs: behaviorPathFor(p.file),
      verdict: { name: basename(p.file), request: posixRel(cwd, p.file), behaviorFile: posixRel(cwd, behaviorPathFor(p.file)), status: "error", changes: [], unverified: [], error: p.error },
    });
  }

  const orphans: Array<{ abs: string; change: Change }> = [];
  if (existsSync(abs) && statSync(abs).isDirectory()) {
    for (const o of findOrphans(abs)) {
      const rel = posixRel(cwd, o);
      orphans.push({
        abs: o,
        change: { id: changeId(rel, "orphaned", ""), kind: "orphaned", severity: "breaking", path: "", message: "contract exists but its request file is gone" },
      });
    }
  }
  return { items, orphans, result };
}

function summarize(items: Internal[], orphans: Array<{ abs: string; change: Change }>): VerifyReport["summary"] {
  const all = items.map((i) => i.verdict);
  const counted = all.flatMap((v) => v.changes).filter((c) => !c.waived && c.kind !== "unrecorded");
  return {
    requests: all.length,
    match: all.filter((v) => v.status === "match").length,
    changed: all.filter((v) => v.status === "changed").length,
    unrecorded: all.filter((v) => v.status === "unrecorded").length,
    errors: all.filter((v) => v.status === "error").length,
    orphaned: orphans.length,
    changes: counted.length,
    breaking: counted.filter((c) => c.severity === "breaking").length,
    additive: counted.filter((c) => c.severity === "additive").length,
    unverified: all.reduce((n, v) => n + v.unverified.length, 0),
    assertionsFailed: all.reduce((n, v) => n + (v.assertionsFailed ?? 0), 0),
  };
}

export async function verifyBehavior(target: string, opts: VerifyOptions = {}): Promise<VerifyReport> {
  const cwd = opts.cwd ?? process.cwd();
  const { items, orphans, result } = await verifyInternal(target, { ...opts, cwd });
  const summary = summarize(items, orphans);
  const unratifiedUnrecorded = items.filter((i) => i.verdict.status === "unrecorded" && !opts.allowUnrecorded).length;
  const failing = summary.changed > 0 || unratifiedUnrecorded > 0 || summary.orphaned > 0 || summary.assertionsFailed > 0;
  const exitCode: 0 | 1 | 2 = failing ? 1 : summary.errors > 0 ? 2 : 0;
  return {
    exitCode,
    ok: exitCode === 0,
    requests: items.map((i) => i.verdict),
    orphaned: orphans.map((o) => ({ behaviorFile: posixRel(cwd, o.abs), change: o.change })),
    summary,
    missingSecrets: result.missingSecrets,
  };
}

// ───────────────────────────── approve ─────────────────────────────

export interface ApproveOptions extends BehaviorRunOptions {
  /** Change ids (from `truspec verify`) to ratify. */
  ids?: string[];
  /** Request paths (or file names) whose every change is ratified — one decision per behavior. */
  requests?: string[];
  /** Why. Required: a ratification without a reason is a rubber stamp. */
  reason: string;
  by?: string;
}

export interface ApproveReport {
  ok: boolean;
  approved: Array<{ request: string; behaviorFile: string; changes: Change[] }>;
  deleted: string[];
  notFound: string[];
  errors: Array<{ request: string; error: string }>;
}

/** Replace the rules at `path` (and beneath it) with what the response now shows there. */
function replaceSubtree(rules: Record<string, PathRule>, path: string, observedDoc: unknown, warn: (m: string) => void): void {
  for (const key of Object.keys(rules)) if (isUnder(key, path)) delete rules[key];
  const map = observe([observedDoc]);
  for (const p of orderedPaths(map)) {
    if (isUnder(p, path)) rules[p] = ruleFor(p, map.get(p) as NonNullable<ReturnType<typeof map.get>>, map, { warn });
  }
}

/** Apply ratified changes to a contract, returning the new contract. */
function applyChanges(contract: BehaviorFile, changes: Change[], observed: ObservedResponse, warn: (m: string) => void): BehaviorFile {
  const response: BehaviorFile["response"] = { ...contract.response, ...(contract.response.body ? { body: { ...contract.response.body } } : {}) };
  const parsed = parseBody(observed);
  for (const c of changes) {
    switch (c.kind as ChangeKind) {
      case "status-changed":
        response.status = observed.status;
        break;
      case "content-type-changed": {
        const ct = mediaType(observed.headers["content-type"]);
        if (ct) response.contentType = ct;
        else delete response.contentType;
        break;
      }
      case "header-changed": {
        const v = observed.headers[c.path];
        const headers = { ...(response.headers ?? {}) };
        if (v === undefined) delete headers[c.path];
        else if (isCommittable(v)) headers[c.path] = v;
        else warn(`header ${c.path} looks like a secret, so it was not pinned`);
        if (Object.keys(headers).length > 0) response.headers = headers;
        else delete response.headers;
        break;
      }
      case "body-kind-changed": {
        response.kind = parsed.kind;
        delete response.body;
        delete response.bodySha256;
        const ct = mediaType(observed.headers["content-type"]);
        if (ct) response.contentType = ct;
        if (parsed.kind === "json") response.body = inferRules(observe([parsed.json]), { warn });
        break;
      }
      case "body-hash-changed":
        response.bodySha256 = sha256(observed.bodyText);
        break;
      case "field-removed": {
        const body = { ...(response.body ?? {}) };
        for (const key of Object.keys(body)) if (isUnder(key, c.path)) delete body[key];
        response.body = body;
        break;
      }
      case "field-added":
      case "type-changed":
      case "format-changed":
      case "value-changed":
      case "became-optional": {
        if (parsed.kind !== "json") break;
        const body = { ...(response.body ?? {}) };
        const prior = body[c.path];
        replaceSubtree(body, c.path, parsed.json, warn);
        // A value change on an `exact` path stays pinned, at the new value.
        const fresh = body[c.path];
        if (c.kind === "value-changed" && prior && levelOf(prior) === "exact" && fresh && fresh.value === undefined) {
          const v = observe([parsed.json]).get(c.path)?.values[0];
          if (isCommittable(v)) {
            fresh.level = "exact";
            fresh.value = v;
            delete fresh.format;
          } else {
            warn(`${c.path}: new value looks like a secret, so it is no longer pinned`);
          }
        } else if (prior && levelOf(prior) === "ignore" && fresh) {
          fresh.level = "ignore";
        }
        response.body = sortRules(body);
        break;
      }
      default:
        break;
    }
  }
  if (response.body) response.body = sortRules(response.body);
  return { ...contract, response };
}

function selectChanges(
  items: Internal[],
  orphans: Array<{ abs: string; change: Change }>,
  opts: ApproveOptions,
): {
  picked: Map<Internal, Change[]>;
  pickedOrphans: Array<{ abs: string; change: Change }>;
  notFound: string[];
  unselectable: Array<{ request: string; error: string }>;
} {
  const picked = new Map<Internal, Change[]>();
  const pickedOrphans: Array<{ abs: string; change: Change }> = [];
  const notFound: string[] = [];
  const unselectable: Array<{ request: string; error: string }> = [];
  const push = (it: Internal, c: Change): void => void picked.set(it, [...(picked.get(it) ?? []), c].filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i));

  for (const id of opts.ids ?? []) {
    const hit = items.flatMap((it) => it.verdict.changes.map((c) => ({ it, c }))).find((x) => x.c.id === id);
    const orphan = orphans.find((o) => o.change.id === id);
    if (hit) push(hit.it, hit.c);
    else if (orphan) pickedOrphans.push(orphan);
    else notFound.push(id);
  }
  for (const q of opts.requests ?? []) {
    const norm = toPosixPath(q);
    const matches = items.filter((it) => it.verdict.request === norm || it.verdict.request.endsWith(`/${norm}`) || it.verdict.behaviorFile === norm);
    const orphanMatches = orphans.filter((o) => o.abs.endsWith(norm) || toPosixPath(o.abs).endsWith(norm));
    if (matches.length === 0 && orphanMatches.length === 0) notFound.push(q);
    for (const it of matches) {
      // Naming a request that has nothing to ratify is a mistake to surface, never a silent success:
      // "Ratified." with nothing ratified is exactly the rubber stamp this command exists to prevent.
      if (it.verdict.status === "error") unselectable.push({ request: it.verdict.request, error: it.verdict.error ?? "the request could not be verified" });
      else if (it.verdict.changes.length === 0) unselectable.push({ request: it.verdict.request, error: "already matches its contract; there is nothing to ratify" });
      for (const c of it.verdict.changes) push(it, c);
    }
    pickedOrphans.push(...orphanMatches);
  }
  return { picked, pickedOrphans, notFound, unselectable };
}

export async function approveChanges(target: string, opts: ApproveOptions): Promise<ApproveReport> {
  const cwd = opts.cwd ?? process.cwd();
  if (!opts.reason || opts.reason.trim().length < 3) {
    throw new Error("approve needs a --reason: a ratification without one is a rubber stamp");
  }
  if ((opts.ids?.length ?? 0) === 0 && (opts.requests?.length ?? 0) === 0) {
    throw new Error("approve needs --id <change> or --request <file>; there is deliberately no approve-everything switch");
  }
  const { items, orphans } = await verifyInternal(target, { ...opts, cwd });
  const { picked, pickedOrphans, notFound, unselectable } = selectChanges(items, orphans, opts);
  const by = resolveApprover(cwd, opts.processEnv ?? process.env, opts.by);
  const at = new Date().toISOString();
  const report: ApproveReport = { ok: true, approved: [], deleted: [], notFound, errors: [...unselectable] };

  for (const [it, changes] of picked) {
    const real = changes;
    try {
      if (it.verdict.status === "unrecorded") {
        const observed = it.observed as ObservedResponse;
        const warnings: string[] = [];
        const built = buildResponse([observed], { warn: (m) => warnings.push(m) });
        if (!built.ok) throw new Error(built.error);
        const fresh = newBehaviorFile(basename(it.file), 1, built.response, requestOperation(it.file));
        writeBehavior(
          it.behaviorAbs,
          withRatification(fresh, { id: real.map((c) => c.id).join("+"), by, at, reason: opts.reason.trim(), changes: ["recorded a new contract"] }),
        );
      } else if (it.contract && it.observed) {
        const warnings: string[] = [];
        let next = applyChanges(it.contract, real, it.observed, (m) => warnings.push(m));
        next = withRatification(next, { id: real.map((c) => c.id).join("+"), by, at, reason: opts.reason.trim(), changes: real.map((c) => c.message) });
        writeBehavior(it.behaviorAbs, next);
      } else {
        throw new Error("nothing to approve: the request did not produce a comparable response");
      }
      report.approved.push({ request: it.verdict.request, behaviorFile: it.verdict.behaviorFile, changes: real });
    } catch (e) {
      report.errors.push({ request: it.verdict.request, error: (e as Error).message });
    }
  }
  for (const o of pickedOrphans) {
    deleteBehavior(o.abs);
    report.deleted.push(posixRel(cwd, o.abs));
  }
  report.ok = report.errors.length === 0 && report.notFound.length === 0;
  return report;
}

// ───────────────────────────── status ─────────────────────────────

export interface BehaviorStatus {
  requests: number;
  withContract: number;
  withoutContract: number;
  /** Share of requests that have a contract, 0–100. */
  coverage: number;
  orphaned: string[];
  contracts: Array<{
    request: string;
    behaviorFile: string;
    operation?: string;
    runs: number;
    paths: number;
    ratifications: number;
    lastRatified?: { by: string; at: string; reason: string };
    invalid?: string;
  }>;
  unrecorded: string[];
}

/** What is under contract — read from disk only, no requests are sent. */
export function behaviorStatus(target: string, opts: { cwd?: string } = {}): BehaviorStatus {
  const cwd = opts.cwd ?? process.cwd();
  const abs = resolve(cwd, target);
  if (!existsSync(abs)) throw new Error(`Path not found: ${target}`);
  const isDir = statSync(abs).isDirectory();
  const files = isDir ? discoverRequests(abs) : [abs];
  const contracts: BehaviorStatus["contracts"] = [];
  const unrecorded: string[] = [];
  for (const file of files) {
    const behaviorAbs = behaviorPathFor(file);
    const request = posixRel(cwd, file);
    if (!existsSync(behaviorAbs)) {
      unrecorded.push(request);
      continue;
    }
    const read = readBehavior(behaviorAbs);
    if (!read.ok) {
      contracts.push({ request, behaviorFile: posixRel(cwd, behaviorAbs), runs: 0, paths: 0, ratifications: 0, invalid: read.error });
      continue;
    }
    const last = read.file.ratified?.at(-1);
    contracts.push({
      request,
      behaviorFile: posixRel(cwd, behaviorAbs),
      ...(read.file.operation ? { operation: read.file.operation } : {}),
      runs: read.file.runs,
      paths: Object.keys(read.file.response.body ?? {}).length,
      ratifications: read.file.ratified?.length ?? 0,
      ...(last ? { lastRatified: { by: last.by, at: last.at, reason: last.reason } } : {}),
    });
  }
  const withContract = contracts.length;
  return {
    requests: files.length,
    withContract,
    withoutContract: unrecorded.length,
    coverage: files.length === 0 ? 0 : Math.round((withContract / files.length) * 100),
    orphaned: isDir ? findOrphans(abs).map((o) => posixRel(cwd, o)) : [],
    contracts,
    unrecorded,
  };
}

