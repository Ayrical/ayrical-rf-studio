import { z } from "zod";

export const API_ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "validation_failed",
  "unsupported_schema_version",
  "revision_conflict",
  "idempotency_conflict",
  "conflict",
  "payload_too_large",
  "quota_exceeded",
  "rate_limited",
  "internal",
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  unsupported_schema_version: 400,
  revision_conflict: 409,
  idempotency_conflict: 409,
  conflict: 409,
  payload_too_large: 413,
  quota_exceeded: 413,
  rate_limited: 429,
  internal: 500,
} as const satisfies Record<ApiErrorCode, number>;

export function httpStatusForErrorCode(code: ApiErrorCode): number {
  return ERROR_STATUS[code];
}

const simpleErrorCodes = API_ERROR_CODES.filter(
  (code) => !["revision_conflict", "quota_exceeded"].includes(code),
) as [
  Exclude<ApiErrorCode, "revision_conflict" | "quota_exceeded">,
  ...Exclude<ApiErrorCode, "revision_conflict" | "quota_exceeded">[],
];

const apiErrorBodySchema = z.discriminatedUnion("code", [
  z.strictObject({
    code: z.enum(simpleErrorCodes),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  z.strictObject({
    code: z.literal("revision_conflict"),
    message: z.string(),
    details: z.strictObject({ currentRevision: z.number().int().nonnegative() }),
  }),
  z.strictObject({
    code: z.literal("quota_exceeded"),
    message: z.string(),
    details: z.strictObject({
      limitBytes: z.number().int().nonnegative(),
      usedBytes: z.number().int().nonnegative(),
    }),
  }),
]);

export const apiErrorEnvelopeSchema = z.strictObject({ error: apiErrorBodySchema });
export type ApiErrorEnvelope = z.infer<typeof apiErrorEnvelopeSchema>;

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details: unknown;
  readonly status: number;

  constructor(code: ApiErrorCode, message: string, details?: unknown, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
    this.status = httpStatusForErrorCode(code);
  }

  toEnvelope(): ApiErrorEnvelope {
    return apiErrorEnvelopeSchema.parse({
      error: {
        code: this.code,
        message: this.message,
        ...(this.details === undefined ? {} : { details: this.details }),
      },
    });
  }
}
