import {
  type Attachment,
  attachmentSchema,
  commitTransaction,
  currentSnapshot,
  currentState,
  HistoryConflictError,
} from "@ayrical-rf/project-core";
import { LocalAttachmentStore, MAX_ATTACHMENT_BYTES } from "./attachment-store.js";
import { scopedScenario } from "./policy.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type { WriteEnvelope, WriteResult } from "./service-types.js";

type AttachmentInput = {
  id: string;
  scenarioId?: string | undefined;
  target: { entityType: Attachment["target"]["entityType"]; entityId?: string | undefined };
  kind: Attachment["kind"];
  filename: string;
  mediaType: string;
  effectiveAt?: string | undefined;
  title?: string | undefined;
  notes?: string | undefined;
  tags: string[];
  source: { encoding: "base64"; content: string };
};

function storeFor(context: ServiceContext): LocalAttachmentStore {
  const repository = context.repository as { path?: string };
  if (!repository.path)
    throw new McpServiceError(
      "validation_failed",
      "Attachments require a file-backed project repository",
    );
  return new LocalAttachmentStore(repository.path);
}

function decodeSource(source: AttachmentInput["source"]): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(source.content))
    throw new McpServiceError(
      "validation_failed",
      "Attachment source is not valid canonical base64",
    );
  const bytes = Buffer.from(source.content, "base64");
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw new McpServiceError(
      "validation_failed",
      `Attachment exceeds the ${MAX_ATTACHMENT_BYTES} byte limit`,
    );
  return bytes;
}

export class AttachmentService {
  constructor(private readonly context: ServiceContext) {}

  async listAttachments(input: {
    scenario_ref?: string | undefined;
    entity_type?: Attachment["target"]["entityType"] | undefined;
    entity_id?: string | undefined;
  }) {
    const ledger = await this.context.load("attachments");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const attachments = (currentState(ledger).attachments ?? []).filter(
      (entry) =>
        (scenarioRef === undefined || entry.scenarioId === scenarioRef) &&
        (input.entity_type === undefined || entry.target.entityType === input.entity_type) &&
        (input.entity_id === undefined || entry.target.entityId === input.entity_id),
    );
    return { attachments, count: attachments.length, revision: currentSnapshot(ledger).revision };
  }

  async getAttachment(input: { attachment_id: string }) {
    const ledger = await this.context.load("attachments");
    const attachment = (currentState(ledger).attachments ?? []).find(
      ({ id }) => id === input.attachment_id,
    );
    if (!attachment)
      throw new McpServiceError("not_found", `Attachment '${input.attachment_id}' was not found`);
    if (attachment.scenarioId) scopedScenario(this.context.scope, attachment.scenarioId);
    const bytes = await storeFor(this.context).read(attachment.sha256);
    return {
      attachment,
      source: { encoding: "base64" as const, content: bytes.toString("base64") },
      revision: currentSnapshot(ledger).revision,
    };
  }

  async addAttachment(
    input: WriteEnvelope & { attachment: AttachmentInput },
  ): Promise<WriteResult> {
    await this.context.load("attachments", true);
    const bytes = decodeSource(input.attachment.source);
    const { source: _source, ...metadata } = input.attachment;
    const semanticInput = {
      ...metadata,
      sha256: await storeFor(this.context).put(bytes),
      byteSize: bytes.byteLength,
    };
    return this.context.write(
      "attachments",
      "add_attachment",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        if ((currentState(ledger).attachments ?? []).some(({ id }) => id === metadata.id))
          throw new HistoryConflictError(
            `Attachment '${metadata.id}' already exists`,
            "dependency",
          );
        const attachment = attachmentSchema.parse({
          ...semanticInput,
          provenance: {
            method: this.context.provenanceMethod,
            actorId: this.context.scope.actorId,
            recordedAt: occurredAt,
          },
        });
        return commitTransaction(
          ledger,
          [{ type: "put-entity", entityType: "attachment", entity: attachment }],
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "add_attachment",
              semanticInput,
            ),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
      metadata.scenarioId === undefined
        ? {}
        : { scenarioWrite: { scenarioRef: metadata.scenarioId } },
    );
  }

  async removeAttachment(input: WriteEnvelope & { attachment_id: string }): Promise<WriteResult> {
    return this.context.write(
      "attachments",
      "remove_attachment",
      input,
      { attachment_id: input.attachment_id },
      (ledger, occurredAt) => {
        const attachment = (currentState(ledger).attachments ?? []).find(
          ({ id }) => id === input.attachment_id,
        );
        if (!attachment)
          throw new McpServiceError(
            "not_found",
            `Attachment '${input.attachment_id}' was not found`,
          );
        return commitTransaction(
          ledger,
          [{ type: "delete-entity", entityType: "attachment", entityId: attachment.id }],
          {
            transactionId: this.context.transactionId(ledger, input, "remove_attachment", {
              attachment_id: input.attachment_id,
            }),
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }
}
