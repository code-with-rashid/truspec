import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Document, type YAMLMap, isMap, parse as parseYaml } from "yaml";
import { SecretLeakError, findSecret } from "./scrub";
import { BEHAVIOR_VERSION, type BehaviorFile, BehaviorFileSchema, type Ratification } from "./schema";

export const REQUEST_SUFFIX = ".tspec.yaml";
export const BEHAVIOR_SUFFIX = ".behavior.yaml";

/** `get-pet.tspec.yaml` → `get-pet.behavior.yaml`, in the same folder. */
export function behaviorPathFor(requestFile: string): string {
  return requestFile.endsWith(REQUEST_SUFFIX)
    ? `${requestFile.slice(0, -REQUEST_SUFFIX.length)}${BEHAVIOR_SUFFIX}`
    : `${requestFile}${BEHAVIOR_SUFFIX}`;
}

/** The request file a behavior file belongs to (by naming convention, not by its `request` key). */
export function requestPathFor(behaviorFile: string): string {
  return `${behaviorFile.slice(0, -BEHAVIOR_SUFFIX.length)}${REQUEST_SUFFIX}`;
}

/** How many ratification entries a file keeps. The git history holds the rest. */
export const MAX_RATIFICATIONS = 20;

export type ReadResult = { ok: true; file: BehaviorFile } | { ok: false; error: string };

export function readBehavior(path: string): ReadResult {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    return { ok: false, error: `invalid YAML: ${(e as Error).message}` };
  }
  const parsed = BehaviorFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".") || "<root>"}: ${i.message}`).join("\n");
    return { ok: false, error: `invalid behavior file:\n${issues}` };
  }
  return { ok: true, file: parsed.data };
}

/** Render a behavior file as YAML: stable key order, one flow-style line per path rule. */
export function serializeBehavior(file: BehaviorFile): string {
  const checked = BehaviorFileSchema.parse(file);
  const doc = new Document(checked);
  const body = doc.getIn(["response", "body"], true) as YAMLMap | undefined;
  if (body && Array.isArray(body.items)) {
    for (const pair of body.items) {
      if (isMap(pair.value)) pair.value.flow = true;
    }
  }
  const header = "# TruSpec behavior contract — record: truspec record · check: truspec verify · change: truspec approve\n";
  return header + doc.toString({ lineWidth: 0 });
}

/**
 * Write a behavior file atomically — after refusing anything secret-shaped.
 *
 * This is the last line of defence for the "no secrets in git" promise: whatever the inference
 * layer did, the finished text is scanned, and a match aborts the write. A temp file plus rename
 * means a crash can never leave a half-written contract that would later read as a mismatch.
 */
export function writeBehavior(path: string, file: BehaviorFile): void {
  const text = serializeBehavior(file);
  // The body digest is a 64-char hex string by design — it is a hash of the body, not a credential —
  // so it is the one field the "long opaque token" rule must not see.
  const hit = findSecret(text.replace(/^\s*bodySha256:.*$/gm, ""));
  if (hit) throw new SecretLeakError(path, hit);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export function deleteBehavior(path: string): void {
  if (existsSync(path)) rmSync(path);
}

/** Append a ratification entry, keeping the most recent {@link MAX_RATIFICATIONS}. */
export function withRatification(file: BehaviorFile, entry: Ratification): BehaviorFile {
  const ratified = [...(file.ratified ?? []), entry].slice(-MAX_RATIFICATIONS);
  return { ...file, ratified };
}

export const newBehaviorFile = (
  request: string,
  runs: number,
  response: BehaviorFile["response"],
  operation?: string,
): BehaviorFile => ({
  tspecBehavior: BEHAVIOR_VERSION,
  request,
  ...(operation ? { operation } : {}),
  runs,
  response,
});
