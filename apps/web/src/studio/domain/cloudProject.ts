import {
  apiErrorEnvelopeSchema,
  commitRequestSchema,
  commitResponseSchema,
  emptyResponseSchema,
  MAX_PULL_LIMIT,
  meResponseSchema,
  paths,
  projectSummarySchema,
  remoteProjectCheckpointSchema,
  remoteProjectHeadSchema,
  syncClientRequestSchema,
  transactionsResponseSchema,
} from "@ayrical-rf/cloud-api";
import {
  type CollaborationRecoveryTransport,
  type RebasedChange,
  recoverProjectLedger,
} from "@ayrical-rf/collaboration-core";
import type { ProjectLedger } from "@ayrical-rf/project-core";
import type { z } from "zod";
import { ApiRequestError } from "../../api/client";

export interface CloudProjectScope {
  cloudProjectId: string;
  userId: string;
  orgId: string;
}

/** One same-origin cookie transport. Reads and writes never refresh tokens or retry implicitly. */
export class CookieCloudProjectTransport implements CollaborationRecoveryTransport {
  constructor(private readonly expectedUserId?: string) {}

  private async request<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}): Promise<T> {
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(init.signal?.reason);
    const timer = setTimeout(
      () => controller.abort(new DOMException("Cloud request timed out", "TimeoutError")),
      30_000,
    );
    init.signal?.addEventListener("abort", forwardAbort, { once: true });
    if (init.signal?.aborted) forwardAbort();
    try {
      controller.signal.throwIfAborted();
      const response = await fetch(path, {
        ...init,
        credentials: "include",
        cache: "no-store",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...(this.expectedUserId === undefined
            ? {}
            : { "X-RFStudio-Expected-User": this.expectedUserId }),
        },
      });
      let value: unknown;
      try {
        value = response.status === 204 ? undefined : await response.json();
      } catch {
        throw new ApiRequestError(response.status, "unknown", "Cloud response was not valid JSON");
      }
      if (!response.ok) {
        const parsed = apiErrorEnvelopeSchema.safeParse(value);
        throw new ApiRequestError(
          response.status,
          parsed.success ? parsed.data.error.code : "unknown",
          parsed.success ? parsed.data.error.message : `Cloud request failed (${response.status})`,
        );
      }
      const parsed = schema.safeParse(value);
      if (!parsed.success)
        throw new ApiRequestError(
          response.status,
          "validation_failed",
          "Cloud response failed validation",
        );
      return parsed.data;
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener("abort", forwardAbort);
    }
  }

  async assertScope(scope: CloudProjectScope, localProjectId: string): Promise<void> {
    const me = await this.request(paths.me, meResponseSchema);
    if (me.user.id !== scope.userId || !me.organizations.some(({ id }) => id === scope.orgId))
      throw new ApiRequestError(
        403,
        "forbidden",
        "The signed-in account or organization changed. Sign in as the original editor to recover this edit.",
      );
    const project = await this.request(paths.project(scope.cloudProjectId), projectSummarySchema);
    if (project.orgId !== scope.orgId || project.localProjectId !== localProjectId)
      throw new ApiRequestError(
        403,
        "forbidden",
        "The cloud project binding changed. The pending edit has been retained.",
      );
  }

  async pull(projectId: string, afterRevision: number, signal?: AbortSignal) {
    const query = new URLSearchParams({
      after: String(afterRevision),
      limit: String(MAX_PULL_LIMIT),
    });
    const response = await this.request(
      `${paths.projectTransactions(projectId)}?${query}`,
      transactionsResponseSchema,
      { ...(signal === undefined ? {} : { signal }) },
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
    return this.request(paths.projectCommits(projectId), commitResponseSchema, {
      method: "POST",
      body: JSON.stringify(body),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  async updateCursor(
    projectId: string,
    clientId: string,
    lastPulledRevision: number,
    lastPushedTransactionId: string | undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(paths.projectSyncClient(projectId, clientId), emptyResponseSchema, {
      method: "PUT",
      ...(signal === undefined ? {} : { signal }),
      body: JSON.stringify(
        syncClientRequestSchema.parse({
          lastPulledRevision,
          ...(lastPushedTransactionId === undefined ? {} : { lastPushedTransactionId }),
        }),
      ),
    });
  }

  loadProjectHead(projectId: string, signal?: AbortSignal) {
    return this.request(paths.projectHead(projectId), remoteProjectHeadSchema, {
      ...(signal === undefined ? {} : { signal }),
    });
  }

  async loadCheckpoint(projectId: string, atOrBeforeRevision: number, signal?: AbortSignal) {
    const query = new URLSearchParams({ atOrBeforeRevision: String(atOrBeforeRevision) });
    const checkpoint = await this.request(
      `${paths.projectLatestCheckpoint(projectId)}?${query}`,
      remoteProjectCheckpointSchema,
      { ...(signal === undefined ? {} : { signal }) },
    );
    if (checkpoint.revision > atOrBeforeRevision)
      throw new Error("Cloud checkpoint exceeds the requested recovery revision");
    return checkpoint;
  }
}

/** Full audited history, including genesis after periodic checkpoints; never a synthetic ledger. */
export function loadCloudProjectLedger(
  projectId: string,
  signal?: AbortSignal,
  expectedUserId?: string,
): Promise<ProjectLedger> {
  return recoverProjectLedger(new CookieCloudProjectTransport(expectedUserId), projectId, signal);
}
