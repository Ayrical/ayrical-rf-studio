import {
  apiErrorEnvelopeSchema,
  commitRequestSchema,
  commitResponseSchema,
  conflictResolutionRecordSchema,
  conflictResolutionResponseSchema,
  DEFAULT_PULL_LIMIT,
  emptyResponseSchema,
  MAX_PULL_LIMIT,
  paths,
  remoteProjectCheckpointSchema,
  remoteProjectHeadSchema,
  syncClientRequestSchema,
  transactionsResponseSchema,
} from "@ayrical-rf/cloud-api";
import {
  type CollaborationRecoveryTransport,
  type CollaborationTransport,
  CollaborationTransportError,
  type ConflictResolutionAuditTransport,
  type ConflictResolutionRecord,
  REVISION_CONFLICT_TRANSPORT_CODE,
  type RebasedChange,
  type RemoteCommit,
  type RemoteProjectCheckpoint,
  type RemoteProjectHead,
} from "@ayrical-rf/collaboration-core";
import type { z } from "zod";
import { HostedOAuthError } from "./oauth.js";
import { requestWithRetry } from "./retry.js";

const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface HostedAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  clientId: string;
}

export interface HostedAuthTokenCapability {
  store(tokens: HostedAuthTokens): Promise<void>;
  load(): Promise<HostedAuthTokens | null>;
  clear(): Promise<void>;
  refresh(tokens: HostedAuthTokens): Promise<HostedAuthTokens>;
}

export function requireHostedAuthTokenCapability(
  value: unknown,
): asserts value is HostedAuthTokenCapability {
  if (typeof value !== "object" || value === null)
    throw new TypeError("Hosted auth token capability is required");
  const candidate = value as Record<string, unknown>;
  for (const method of ["store", "load", "clear", "refresh"] as const) {
    if (typeof candidate[method] !== "function")
      throw new TypeError(`Hosted auth token capability must implement ${method}()`);
  }
}

export interface HttpCollaborationTransportOptions {
  fetch?: typeof globalThis.fetch;
  pullLimit?: number;
  clientName?: string;
  platform?: string;
  requestTimeoutMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

export class HttpCollaborationTransport
  implements
    CollaborationTransport,
    CollaborationRecoveryTransport,
    ConflictResolutionAuditTransport
{
  readonly #baseUrl: string;
  readonly #auth: HostedAuthTokenCapability;
  readonly #fetch: typeof globalThis.fetch;
  readonly #pullLimit: number;
  readonly #clientName: string | undefined;
  readonly #platform: string | undefined;
  readonly #requestTimeoutMs: number | undefined;
  readonly #sleep: ((milliseconds: number) => Promise<void>) | undefined;
  readonly #now: (() => number) | undefined;

  constructor(
    baseUrl: string,
    auth: HostedAuthTokenCapability,
    options: HttpCollaborationTransportOptions = {},
  ) {
    requireHostedAuthTokenCapability(auth);
    const url = new URL(baseUrl);
    this.#baseUrl = url.toString().replace(/\/$/u, "");
    const pullLimit = options.pullLimit ?? DEFAULT_PULL_LIMIT;
    if (!Number.isSafeInteger(pullLimit) || pullLimit < 1 || pullLimit > MAX_PULL_LIMIT)
      throw new RangeError(`pullLimit must be between 1 and ${MAX_PULL_LIMIT}`);
    this.#auth = auth;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#pullLimit = pullLimit;
    this.#clientName = options.clientName;
    this.#platform = options.platform;
    if (
      options.requestTimeoutMs !== undefined &&
      (!Number.isSafeInteger(options.requestTimeoutMs) ||
        options.requestTimeoutMs < 1 ||
        options.requestTimeoutMs > MAX_TIMER_DELAY_MS)
    )
      throw new RangeError(`requestTimeoutMs must be between 1 and ${MAX_TIMER_DELAY_MS}`);
    this.#requestTimeoutMs = options.requestTimeoutMs;
    this.#sleep = options.sleep;
    this.#now = options.now;
  }

  async #request<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
    retry = false,
  ): Promise<T> {
    let tokens = await this.#auth.load();
    if (!tokens)
      throw new CollaborationTransportError("Hosted authentication is required", {
        code: "unauthorized",
      });
    const retryBudget = { remaining: 2 };
    const send = (accessToken: string) =>
      requestWithRetry(
        () => {
          const signal =
            this.#requestTimeoutMs === undefined
              ? init.signal
              : init.signal == null
                ? AbortSignal.timeout(this.#requestTimeoutMs)
                : AbortSignal.any([init.signal, AbortSignal.timeout(this.#requestTimeoutMs)]);
          return this.#fetch(`${this.#baseUrl}${path}`, {
            ...init,
            ...(signal === undefined ? {} : { signal }),
            headers: {
              ...(init.body === undefined ? {} : { "content-type": "application/json" }),
              ...init.headers,
              authorization: `Bearer ${accessToken}`,
            },
          });
        },
        {
          enabled: retry,
          ...(this.#requestTimeoutMs === undefined
            ? {}
            : { requestTimeoutMs: this.#requestTimeoutMs }),
          ...(init.signal == null ? {} : { signal: init.signal }),
          ...(this.#sleep === undefined ? {} : { sleep: this.#sleep }),
          ...(this.#now === undefined ? {} : { now: this.#now }),
          budget: retryBudget,
        },
      );
    let response = await send(tokens.accessToken);
    if (response.status === 401) {
      try {
        tokens = await this.#auth.refresh(tokens);
        await this.#auth.store(tokens);
      } catch (cause) {
        if (
          cause instanceof HostedOAuthError &&
          (cause.status === undefined || (cause.status >= 400 && cause.status < 500))
        ) {
          throw new CollaborationTransportError("Hosted authentication refresh failed", {
            code: "unauthorized",
            cause,
          });
        }
        throw cause;
      }
      response = await send(tokens.accessToken);
    }
    if (!response.ok) {
      let parsed: ReturnType<typeof apiErrorEnvelopeSchema.safeParse>;
      try {
        parsed = apiErrorEnvelopeSchema.safeParse(await response.json());
      } catch {
        parsed = apiErrorEnvelopeSchema.safeParse(undefined);
      }
      if (!parsed.success) {
        throw new CollaborationTransportError(
          `HTTP request failed with status ${response.status}`,
          {
            code: response.status === 401 ? "unauthorized" : `http_${response.status}`,
          },
        );
      }
      const error = parsed.data.error;
      if (response.status >= 500) {
        throw new CollaborationTransportError(error.message, {
          code: `http_${response.status}`,
          ...(error.details === undefined ? {} : { details: error.details }),
        });
      }
      if (error.code === "revision_conflict") {
        throw new CollaborationTransportError(error.message, {
          code: REVISION_CONFLICT_TRANSPORT_CODE,
          details: { currentRevision: error.details.currentRevision },
        });
      }
      throw new CollaborationTransportError(error.message, {
        code: error.code,
        ...(error.details === undefined ? {} : { details: error.details }),
      });
    }
    let value: unknown;
    try {
      value = response.status === 204 ? undefined : await response.json();
    } catch (cause) {
      throw new CollaborationTransportError("Cloud response was not valid JSON", {
        code: "invalid_response",
        cause,
      });
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new CollaborationTransportError("Cloud response failed schema validation", {
        code: "invalid_response",
        details: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  async pull(
    projectId: string,
    afterRevision: number,
    signal?: AbortSignal,
  ): Promise<RemoteCommit[]> {
    const query = new URLSearchParams({
      after: String(afterRevision),
      limit: String(this.#pullLimit),
    });
    const response = await this.#request(
      `${paths.projectTransactions(projectId)}?${query}`,
      transactionsResponseSchema,
      { method: "GET", ...(signal === undefined ? {} : { signal }) },
      true,
    );
    return response.commits;
  }

  async push(projectId: string, change: RebasedChange, signal?: AbortSignal) {
    const body = commitRequestSchema.parse({
      originalTransactionId: change.originalTransactionId,
      transactionId: change.transactionId,
      baseRevision: change.baseRevision,
      transaction: change.transaction,
      resultingState: change.resultingState,
      snapshotChecksum: change.snapshotChecksum,
    });
    // Commit replay is the sole retryable POST: transactionId is the protocol's
    // idempotency key, and duplicate commits return the original result.
    return this.#request(
      paths.projectCommits(projectId),
      commitResponseSchema,
      {
        method: "POST",
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
      true,
    );
  }

  async updateCursor(
    projectId: string,
    clientId: string,
    lastPulledRevision: number,
    lastPushedTransactionId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const body = syncClientRequestSchema.parse({
      lastPulledRevision,
      ...(lastPushedTransactionId === undefined ? {} : { lastPushedTransactionId }),
      ...(this.#clientName === undefined ? {} : { clientName: this.#clientName }),
      ...(this.#platform === undefined ? {} : { platform: this.#platform }),
    });
    await this.#request(
      paths.projectSyncClient(projectId, clientId),
      emptyResponseSchema,
      {
        method: "PUT",
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
      true,
    );
  }

  async loadProjectHead(projectId: string, signal?: AbortSignal): Promise<RemoteProjectHead> {
    return this.#request(
      paths.projectHead(projectId),
      remoteProjectHeadSchema,
      {
        method: "GET",
        ...(signal === undefined ? {} : { signal }),
      },
      true,
    );
  }

  async loadCheckpoint(
    projectId: string,
    atOrBeforeRevision: number,
    signal?: AbortSignal,
  ): Promise<RemoteProjectCheckpoint> {
    if (!Number.isSafeInteger(atOrBeforeRevision) || atOrBeforeRevision < 0)
      throw new RangeError("atOrBeforeRevision must be a non-negative safe integer");
    const query = new URLSearchParams({ atOrBeforeRevision: String(atOrBeforeRevision) });
    const checkpoint = await this.#request(
      `${paths.projectLatestCheckpoint(projectId)}?${query}`,
      remoteProjectCheckpointSchema,
      {
        method: "GET",
        ...(signal === undefined ? {} : { signal }),
      },
      true,
    );
    if (checkpoint.revision > atOrBeforeRevision)
      throw new CollaborationTransportError(
        `Latest checkpoint revision ${checkpoint.revision} exceeds requested revision ${atOrBeforeRevision}`,
        { code: "checkpoint_out_of_range" },
      );
    return checkpoint;
  }

  async pushConflictResolutionAudit(
    projectId: string,
    record: ConflictResolutionRecord,
    signal?: AbortSignal,
  ) {
    const body = conflictResolutionRecordSchema.parse(record);
    return this.#request(
      paths.projectConflictResolutions(projectId),
      conflictResolutionResponseSchema,
      {
        method: "POST",
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      },
    );
  }
}
