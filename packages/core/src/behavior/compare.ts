import { createHash } from "node:crypto";
import {
  type Observed,
  type ObservedMap,
  collapseTypes,
  isOptional,
  isUnder,
  matchesFormat,
  observe,
  typeAllowed,
} from "./infer";
import { type BehaviorFile, type PathRule, levelOf, typesOf } from "./schema";

export type ChangeKind =
  | "status-changed"
  | "content-type-changed"
  | "body-kind-changed"
  | "header-changed"
  | "body-hash-changed"
  | "field-removed"
  | "field-added"
  | "type-changed"
  | "format-changed"
  | "value-changed"
  | "became-optional"
  | "unrecorded"
  | "orphaned";

/**
 * `breaking` changes can break a consumer; `additive` ones (a new field) usually cannot. Both are
 * behavior changes and both need a human — severity only decides whether `--allow-additive`
 * may wave one through.
 */
export type Severity = "breaking" | "additive";

export interface Change {
  /** Stable id: the same change to the same request always has the same id. */
  id: string;
  kind: ChangeKind;
  severity: Severity;
  /** JSON path, header name, or empty for response-level changes. */
  path: string;
  was?: string;
  now?: string;
  message: string;
  /** Set by `--allow-additive` / `--allow-unrecorded`: reported, but does not fail the gate. */
  waived?: boolean;
}

/** What a real response looked like, reduced to what the contract can be compared with. */
export interface ObservedResponse {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  binary?: boolean;
}

export interface Comparison {
  changes: Change[];
  /** Contract paths the response gave no evidence about (e.g. children of an empty array). */
  unverified: string[];
}

export const mediaType = (contentType: string | undefined): string | undefined =>
  contentType?.split(";")[0]?.trim().toLowerCase() || undefined;

export function changeId(request: string, kind: ChangeKind, path: string): string {
  return createHash("sha1").update(`${request}\n${kind}\n${path}`).digest("hex").slice(0, 8);
}

export interface ParsedBody {
  kind: BehaviorFile["response"]["kind"];
  json?: unknown;
}

/** Classify a response body: empty, binary, JSON, or text. */
export function parseBody(res: ObservedResponse): ParsedBody {
  if (res.binary) return { kind: "binary" };
  if (res.bodyText.trim() === "") return { kind: "empty" };
  const ct = mediaType(res.headers["content-type"]);
  const jsonish = ct === undefined || ct.includes("json") || /^[\s]*[{["\d-tfn]/.test(res.bodyText);
  if (jsonish) {
    try {
      return { kind: "json", json: JSON.parse(res.bodyText) };
    } catch {
      /* not JSON after all */
    }
  }
  return { kind: "text" };
}

export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

const show = (v: unknown): string => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

/**
 * Compare a recorded contract with one real response.
 *
 * The comparison is deterministic and local: no model, no network, no clock. The same inputs give
 * the same list of changes in the same order, which is what lets a CI gate be trusted.
 */
export function compareBehavior(contract: BehaviorFile, observed: ObservedResponse, requestKey = contract.request): Comparison {
  const changes: Change[] = [];
  const unverified: string[] = [];
  const add = (kind: ChangeKind, severity: Severity, path: string, message: string, was?: string, now?: string): void => {
    changes.push({
      id: changeId(requestKey, kind, path),
      kind,
      severity,
      path,
      message,
      ...(was === undefined ? {} : { was }),
      ...(now === undefined ? {} : { now }),
    });
  };
  const exp = contract.response;

  if (observed.status !== exp.status) {
    add("status-changed", "breaking", "", `status changed from ${exp.status} to ${observed.status}`, String(exp.status), String(observed.status));
  }

  const ct = mediaType(observed.headers["content-type"]);
  if (exp.contentType !== undefined && ct !== exp.contentType) {
    add("content-type-changed", "breaking", "", `content type changed from ${exp.contentType} to ${ct ?? "none"}`, exp.contentType, ct ?? "none");
  }

  for (const [name, wanted] of Object.entries(exp.headers ?? {})) {
    const got = observed.headers[name.toLowerCase()];
    if (got !== wanted) {
      add("header-changed", "breaking", name.toLowerCase(), `header ${name} changed`, wanted, got ?? "(absent)");
    }
  }

  const body = parseBody(observed);
  if (body.kind !== exp.kind) {
    add("body-kind-changed", "breaking", "", `body changed from ${exp.kind} to ${body.kind}`, exp.kind, body.kind);
    return { changes, unverified };
  }

  if (body.kind === "text" && exp.bodySha256 !== undefined && sha256(observed.bodyText) !== exp.bodySha256) {
    add("body-hash-changed", "breaking", "", "text body changed", exp.bodySha256.slice(0, 12), sha256(observed.bodyText).slice(0, 12));
  }

  if (body.kind === "json" && exp.body) compareJson(exp.body, observe([body.json]), add, unverified);
  return { changes, unverified };
}

type Add = (kind: ChangeKind, severity: Severity, path: string, message: string, was?: string, now?: string) => void;

function compareJson(rules: Record<string, PathRule>, obs: ObservedMap, add: Add, unverified: string[]): void {
  const ignored = Object.entries(rules)
    .filter(([, r]) => levelOf(r) === "ignore")
    .map(([p]) => p);
  const underIgnore = (p: string): boolean => ignored.some((i) => isUnder(p, i));
  /** Paths whose subtree must not be examined further: removed, retyped, or ignored. */
  const skipped: string[] = [];
  const skippedUnder = (p: string): boolean => skipped.some((s) => p !== s && isUnder(p, s));

  for (const [path, rule] of Object.entries(rules)) {
    if (underIgnore(path) || skippedUnder(path)) continue;
    const o = obs.get(path);

    if (!o) {
      // Children of an array element are absent when the array was empty — no evidence either way.
      const emptyArray = emptyArrayAncestor(path, obs);
      if (emptyArray) {
        unverified.push(path);
        continue;
      }
      skipped.push(path);
      if (!rule.optional) {
        add("field-removed", "breaking", path, `${path} is no longer present`, typesOf(rule).join("|"));
      }
      continue;
    }

    const bad = [...o.types].filter((t) => !typeAllowed(rule, t));
    if (bad.length > 0) {
      skipped.push(path);
      add("type-changed", "breaking", path, `${path} changed type`, typesOf(rule).join("|"), collapseTypes(o.types).join("|"));
      continue;
    }

    const level = levelOf(rule);
    if (level === "format" && rule.format) {
      const offender = o.values.find((v) => typeof v === "string" && !matchesFormat(v, rule.format as string));
      if (offender !== undefined) {
        add("format-changed", "breaking", path, `${path} no longer matches format ${rule.format}`, rule.format, "free text");
      }
    }
    if (level === "exact" && !o.values.every((v) => Object.is(v, rule.value) || JSON.stringify(v) === JSON.stringify(rule.value))) {
      const offender = o.values.find((v) => JSON.stringify(v) !== JSON.stringify(rule.value));
      add("value-changed", "breaking", path, `${path} changed value`, show(rule.value), show(offender));
    }
    if (!rule.optional && isOptional(obs, path)) {
      add("became-optional", "breaking", path, `${path} is now missing from some responses`);
    }
  }

  // New paths: report the topmost one only, so a new object is one change, not twenty.
  const newPaths: string[] = [];
  for (const path of obs.keys()) {
    if (path === "$" || path in rules || underIgnore(path)) continue;
    // Skip anything beneath a path the contract already knows is gone or retyped.
    if (skippedUnder(path) || skipped.some((s) => isUnder(path, s))) continue;
    if (newPaths.some((p) => isUnder(path, p))) continue;
    newPaths.push(path);
  }
  for (const path of newPaths) {
    const o = obs.get(path) as Observed;
    add("field-added", "additive", path, `${path} is new`, undefined, collapseTypes(o.types).join("|"));
  }
}

/** If `path` sits under `…[]` and the array it iterates was present but empty, return that array path. */
function emptyArrayAncestor(path: string, obs: ObservedMap): string | undefined {
  let idx = path.indexOf("[]");
  while (idx !== -1) {
    const arrayPath = path.slice(0, idx);
    const el = path.slice(0, idx + 2);
    const arr = obs.get(arrayPath);
    if (arr && arr.arrays > 0 && !obs.has(el)) return arrayPath;
    idx = path.indexOf("[]", idx + 2);
  }
  return undefined;
}
