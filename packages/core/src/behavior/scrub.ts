/**
 * Secret detection for recorded behavior.
 *
 * A behavior file is committed to git, so anything written into it is published. The contract is
 * built from *shapes*, not values, which removes most of the risk by construction — but two things
 * still carry values: `exact`-level pins and pinned headers. Both pass through here, and the final
 * file is scanned once more before it touches the disk. This is deliberately conservative: a false
 * positive costs a downgrade from `exact` to `type`; a false negative costs a leaked credential.
 */

interface SecretPattern {
  name: string;
  re: RegExp;
}

const PATTERNS: SecretPattern[] = [
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/ },
  { name: "bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i },
  { name: "basic credentials", re: /\bBasic\s+[A-Za-z0-9+/=]{12,}/ },
  { name: "AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Stripe key", re: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}\b/ },
  { name: "OpenAI/Anthropic-style key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "URL credentials", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i },
  { name: "masked secret", re: /\*\*\*/ },
  // Long opaque blobs: a 32+ char run of base64/hex-ish characters with both letters and digits.
  { name: "long opaque token", re: /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/ },
];

/** The name of the first secret pattern `text` matches, or `undefined` when it looks clean. */
export function findSecret(text: string): string | undefined {
  // A UUID is a long hex-and-dash run but is an identifier, not a credential; blank it so the
  // "long opaque token" rule does not turn every recorded id into a false alarm.
  const withoutUuids = text.replace(UUID_GLOBAL, "00000000");
  for (const { name, re } of PATTERNS) if (re.test(withoutUuids)) return name;
  return undefined;
}

const UUID_GLOBAL = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/** True when a value is safe to commit to a behavior file. */
export function isCommittable(value: unknown): boolean {
  if (typeof value === "string") return findSecret(value) === undefined;
  if (value === null || typeof value === "number" || typeof value === "boolean") return true;
  return false;
}

/** Thrown when a behavior file about to be written would contain something secret-shaped. */
export class SecretLeakError extends Error {
  constructor(
    readonly file: string,
    readonly pattern: string,
  ) {
    super(`refusing to write ${file}: it contains a ${pattern}. Nothing was written.`);
    this.name = "SecretLeakError";
  }
}

/**
 * Mask secret-shaped substrings in free text (messages bound for an agent, a PR comment, a log).
 * Behavior reports only carry paths and type names, so this is a backstop, not the main defence.
 */
export function redactTokens(text: string): string {
  let out = text;
  for (const { name, re } of PATTERNS) {
    if (name === "masked secret") continue;
    out = out.replace(new RegExp(re.source, `${re.flags.replace("g", "")}g`), "[redacted]");
  }
  return out;
}
