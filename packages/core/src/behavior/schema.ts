import { z } from "zod";

/**
 * Version of the behavior-contract file format. Bump on any breaking change and ship a migration —
 * the same rule the request format follows. The format is specified in `docs/behavior-format.md`.
 */
export const BEHAVIOR_VERSION = "1";

/** The JSON types a recorded path can have. `integer` is a `number` with no fractional part. */
export const JsonTypeSchema = z.enum(["null", "boolean", "integer", "number", "string", "object", "array"]);
export type JsonType = z.infer<typeof JsonTypeSchema>;

/**
 * How strictly a path is compared.
 *
 * - `type`   — the value must have the recorded JSON type (the default; survives volatile data).
 * - `format` — the value must also match a recognised string format (uuid, date-time, email, …).
 * - `exact`  — the value must equal `value`. Opt-in: it is the level that produces noise.
 * - `ignore` — the path (and everything under it) is not compared. The human's noise switch.
 */
export const LevelSchema = z.enum(["type", "format", "exact", "ignore"]);
export type Level = z.infer<typeof LevelSchema>;

/** The rule for one JSON path of the response body. */
export const PathRuleSchema = z
  .object({
    type: z.union([JsonTypeSchema, z.array(JsonTypeSchema).min(2)]),
    format: z.string().optional(),
    level: LevelSchema.optional(),
    value: z.unknown().optional(),
    optional: z.literal(true).optional(),
  })
  .strict();
export type PathRule = z.infer<typeof PathRuleSchema>;

export const BodyKindSchema = z.enum(["json", "text", "empty", "binary"]);
export type BodyKind = z.infer<typeof BodyKindSchema>;

/** One human decision, recorded next to the behavior it changed. */
export const RatificationSchema = z
  .object({
    id: z.string(),
    by: z.string(),
    at: z.string(),
    reason: z.string(),
    changes: z.array(z.string()),
  })
  .strict();
export type Ratification = z.infer<typeof RatificationSchema>;

export const BehaviorFileSchema = z
  .object({
    tspecBehavior: z.literal(BEHAVIOR_VERSION),
    /** The request file this contract belongs to, relative to the behavior file. */
    request: z.string(),
    /** `METHOD /path` of the linked OpenAPI operation, when the request declares one. */
    operation: z.string().optional(),
    /** How many observations the contract was inferred from. */
    runs: z.number().int().min(1),
    response: z
      .object({
        status: z.number().int(),
        /** Media type only (`application/json`), never the charset or boundary. */
        contentType: z.string().optional(),
        kind: BodyKindSchema,
        /** Extra headers pinned by name (lower-case). Opt-in: headers are noisy. */
        headers: z.record(z.string(), z.string()).optional(),
        /** JSON body rules keyed by path (`$`, `$.id`, `$.items[].name`). */
        body: z.record(z.string(), PathRuleSchema).optional(),
        /** SHA-256 of a text body, recorded only in `--strict` mode. */
        bodySha256: z.string().optional(),
      })
      .strict(),
    ratified: z.array(RatificationSchema).optional(),
  })
  .strict();
export type BehaviorFile = z.infer<typeof BehaviorFileSchema>;

/** Effective level of a rule: an explicit `level`, else `format` when a format is set, else `type`. */
export function levelOf(rule: PathRule): Level {
  return rule.level ?? (rule.format ? "format" : "type");
}

export const typesOf = (rule: PathRule): JsonType[] => (Array.isArray(rule.type) ? rule.type : [rule.type]);
