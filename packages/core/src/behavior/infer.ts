import { isCommittable } from "./scrub";
import type { JsonType, PathRule } from "./schema";
import { typesOf } from "./schema";

/** Recognised string formats, in the order they are tried. */
const FORMATS: Array<{ name: string; re: RegExp }> = [
  { name: "uuid", re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
  {
    name: "date-time",
    re: /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?$/,
  },
  { name: "date", re: /^\d{4}-\d{2}-\d{2}$/ },
  { name: "email", re: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
  { name: "uri", re: /^https?:\/\/\S+$/i },
];

export const FORMAT_NAMES: string[] = FORMATS.map((f) => f.name);

/** The format class of a string, or `undefined` when it is free text. */
export function detectFormat(s: string): string | undefined {
  return FORMATS.find((f) => f.re.test(s))?.name;
}

/** Does `value` belong to the named format class? Unknown format names never match. */
export function matchesFormat(value: string, format: string): boolean {
  return FORMATS.find((f) => f.name === format)?.re.test(value) ?? false;
}

/** The JSON type of a parsed value. */
export function typeOfValue(v: unknown): JsonType {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "string") return "string";
  return "object";
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const childPath = (parent: string, key: string): string =>
  IDENT.test(key) ? `${parent}.${key}` : `${parent}[${JSON.stringify(key)}]`;
export const elementPath = (parent: string): string => `${parent}[]`;

/** True when `path` is `ancestor` itself or lies beneath it. */
export function isUnder(path: string, ancestor: string): boolean {
  if (path === ancestor) return true;
  if (!path.startsWith(ancestor)) return false;
  const next = path[ancestor.length];
  return next === "." || next === "[";
}

/** What was seen at one path across every observation. */
export interface Observed {
  types: Set<JsonType>;
  /** Format class of each string seen (`undefined` = free text). */
  formats: Array<string | undefined>;
  /** Every primitive value seen, in order — used by `exact` and `--strict`. */
  values: unknown[];
  /** How many times the path was present. */
  seen: number;
  /** The path of the object this key lives under (object members only). */
  parent?: string;
  /** Object instances seen at this path — the denominator for "is a child optional?". */
  objects: number;
  /** Array instances seen at this path, and how many of them had at least one element. */
  arrays: number;
  nonEmptyArrays: number;
}

export type ObservedMap = Map<string, Observed>;

function nodeFor(map: ObservedMap, path: string, parent?: string): Observed {
  let n = map.get(path);
  if (!n) {
    n = {
      types: new Set(),
      formats: [],
      values: [],
      seen: 0,
      objects: 0,
      arrays: 0,
      nonEmptyArrays: 0,
      ...(parent === undefined ? {} : { parent }),
    };
    map.set(path, n);
  }
  return n;
}

/** Cap on how deep and wide the walk goes, so a hostile response cannot exhaust memory. */
const MAX_DEPTH = 24;
const MAX_PATHS = 5_000;
/** An object with more distinct keys than this is a map/dictionary, not a record — see below. */
const MAX_OBJECT_KEYS = 200;

function walk(map: ObservedMap, value: unknown, path: string, parent: string | undefined, depth: number): void {
  if (map.size > MAX_PATHS || depth > MAX_DEPTH) return;
  const node = nodeFor(map, path, parent);
  node.seen += 1;
  const t = typeOfValue(value);
  node.types.add(t);
  if (t === "object") {
    node.objects += 1;
    const entries = Object.entries(value as Record<string, unknown>);
    // A dictionary keyed by ids (`{ "u_1": {...}, "u_2": {...} }`) would record one path per key,
    // and the contract would then churn with the data. Past this width we record the object as an
    // opaque object and stop: its keys are data, not structure.
    if (entries.length > MAX_OBJECT_KEYS) return;
    for (const [k, v] of entries) walk(map, v, childPath(path, k), path, depth + 1);
  } else if (t === "array") {
    node.arrays += 1;
    const arr = value as unknown[];
    if (arr.length > 0) node.nonEmptyArrays += 1;
    for (const el of arr) walk(map, el, elementPath(path), undefined, depth + 1);
  } else {
    node.values.push(value);
    node.formats.push(t === "string" ? detectFormat(value as string) : undefined);
  }
}

/** Walk one or more parsed JSON documents and collect what was seen at each path. */
export function observe(documents: unknown[]): ObservedMap {
  const map: ObservedMap = new Map();
  for (const doc of documents) walk(map, doc, "$", undefined, 0);
  return map;
}

/** A key is optional when it was missing from at least one instance of its parent object. */
export function isOptional(map: ObservedMap, path: string): boolean {
  const n = map.get(path);
  if (!n?.parent) return false;
  const parent = map.get(n.parent);
  return parent !== undefined && n.seen < parent.objects;
}

export function collapseTypes(types: Set<JsonType>): JsonType[] {
  const t = new Set(types);
  if (t.has("integer") && t.has("number")) t.delete("integer");
  const order: JsonType[] = ["null", "boolean", "integer", "number", "string", "object", "array"];
  return order.filter((x) => t.has(x));
}

export interface InferOptions {
  /** Pin identical-across-runs primitive values at `exact` level. */
  strict?: boolean;
  /** Called when something is deliberately not recorded (secret-shaped value, etc.). */
  warn?: (message: string) => void;
}

/** Build the rule for one observed path. */
export function ruleFor(path: string, n: Observed, map: ObservedMap, opts: InferOptions = {}): PathRule {
  const types = collapseTypes(n.types);
  const rule: PathRule = { type: types.length === 1 ? (types[0] as JsonType) : types };
  if (isOptional(map, path)) rule.optional = true;

  const primitiveOnly = types.every((t) => t !== "object" && t !== "array");
  if (!primitiveOnly || n.values.length === 0) return rule;

  // Format class: every string observed at this path belongs to the same recognised class.
  const strings = n.formats.filter((_, i) => typeof n.values[i] === "string");
  const first = strings[0];
  if (strings.length > 0 && first !== undefined && strings.every((f) => f === first)) {
    rule.format = first;
    rule.level = "format";
  }

  if (opts.strict) {
    const v0 = n.values[0];
    const stable = n.values.every((v) => v === v0);
    if (stable) {
      if (isCommittable(v0)) {
        rule.level = "exact";
        rule.value = v0;
        delete rule.format;
      } else {
        opts.warn?.(`${path}: value looks like a secret, so it was not pinned (recorded as ${rule.format ?? types.join("|")} only)`);
      }
    }
  }
  return rule;
}

/** Turn observations into the ordered path → rule map stored in a behavior file. */
export function inferRules(map: ObservedMap, opts: InferOptions = {}): Record<string, PathRule> {
  const out: Record<string, PathRule> = {};
  for (const path of orderedPaths(map)) out[path] = ruleFor(path, map.get(path) as Observed, map, opts);
  return out;
}

const segments = (p: string): string[] => p.split(/(?=[.[])/);

/** Document order: parents before children, sibling keys alphabetical. */
export function comparePaths(a: string, b: string): number {
  const sa = segments(a);
  const sb = segments(b);
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    if (sa[i] !== sb[i]) return (sa[i] as string) < (sb[i] as string) ? -1 : 1;
  }
  return sa.length - sb.length;
}

/** Document order with object keys sorted, so the same API always serialises the same way. */
export function orderedPaths(map: ObservedMap): string[] {
  return [...map.keys()].sort(comparePaths);
}

/** Re-sort a rules object into document order. */
export function sortRules(rules: Record<string, PathRule>): Record<string, PathRule> {
  return Object.fromEntries(Object.entries(rules).sort(([a], [b]) => comparePaths(a, b)));
}

/** Does the contract rule allow an observed JSON type? `integer` satisfies `number`. */
export function typeAllowed(rule: PathRule, observed: JsonType): boolean {
  const allowed = typesOf(rule);
  return allowed.includes(observed) || (observed === "integer" && allowed.includes("number"));
}

