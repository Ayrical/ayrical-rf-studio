import type {
  ConflictResolutionRecord,
  RebasedChange,
  RemoteCommit,
  RemoteProjectCheckpoint,
  RemoteProjectHead,
  RemoteTransaction,
} from "@ayrical-rf/collaboration-core";
import {
  projectLedgerSchema as coreProjectLedgerSchema,
  projectStateSchema as coreProjectStateSchema,
  type LifecycleState,
  PORTABLE_FORMAT,
  type ProjectLedger,
  type ProjectState,
  type Transaction,
} from "@ayrical-rf/project-core";
import { z } from "zod";
import { orgRoleSchema } from "./authorization.js";

export const isoDateTimeSchema = z.iso.datetime({ offset: true });
const idSchema = z.string().min(1);
const revisionSchema = z.number().int().nonnegative();
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const jsonObjectSchema = z.record(z.string(), z.unknown());

export const lifecycleStateSchema = z.enum([
  "proposed",
  "quoted",
  "approved",
  "installed",
  "live",
  "retired",
]) satisfies z.ZodType<LifecycleState>;

export const scenarioIndexEntrySchema = z.strictObject({
  externalId: idSchema,
  name: z.string().min(1),
  state: z.enum(["draft", "in-review", "approved", "archived"]),
  baseExternalId: idSchema.optional(),
  headRevision: revisionSchema,
});
export type ScenarioIndexEntry = z.infer<typeof scenarioIndexEntrySchema>;

export const projectSummarySchema = z.strictObject({
  id: idSchema,
  orgId: idSchema,
  localProjectId: idSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  lifecycleState: lifecycleStateSchema,
  portableFormat: z.literal(PORTABLE_FORMAT),
  portableFormatVersion: z.number().int().positive(),
  projectSchemaVersion: z.number().int().positive(),
  currentRevision: revisionSchema,
  createdBy: idSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  archivedAt: isoDateTimeSchema.optional(),
  scenarios: z.array(scenarioIndexEntrySchema),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectLedgerSchema = z
  .custom<ProjectLedger>((value) => coreProjectLedgerSchema.safeParse(value).success)
  .meta({ description: "A validated @ayrical-rf/project-core ProjectLedger." });

export const projectStateSchema = z
  .custom<ProjectState>((value) => coreProjectStateSchema.safeParse(value).success)
  .meta({ description: "A validated @ayrical-rf/project-core ProjectState." });

const projectEventSchema = jsonObjectSchema.refine(
  (event) => typeof event.type === "string" && event.type.length > 0,
  "A project event must have a type",
);

const transactionContractSchema = z.strictObject({
  id: idSchema,
  commandChecksum: z.string().min(1),
  chainChecksum: z.string().min(1),
  actorId: idSchema,
  actorType: z.enum(["human", "agent", "system"]),
  occurredAt: isoDateTimeSchema,
  expectedRevision: revisionSchema.optional(),
  reason: z.string().optional(),
  revertsTransactionId: idSchema.optional(),
  baseRevision: revisionSchema,
  committedRevision: revisionSchema,
  events: z.array(projectEventSchema),
});

export const transactionSchema = transactionContractSchema as unknown as z.ZodType<Transaction>;
export const remoteTransactionSchema = transactionContractSchema.partial({
  chainChecksum: true,
}) as unknown as z.ZodType<RemoteTransaction>;

export const remoteCommitSchema = z.strictObject({
  transaction: remoteTransactionSchema,
  resultingState: projectStateSchema.optional(),
  snapshotChecksum: z.string().min(1),
}) as unknown as z.ZodType<RemoteCommit>;

export const remoteProjectHeadSchema = z.strictObject({
  revision: revisionSchema,
  state: projectStateSchema,
  snapshotChecksum: z.string().min(1),
  stateSha256: sha256Schema,
}) satisfies z.ZodType<RemoteProjectHead>;

/** A decimal query bound; empty, signed, fractional and unsafe values are rejected. */
export const projectCheckpointQuerySchema = z.strictObject({
  atOrBeforeRevision: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .pipe(z.coerce.number<string>().int().nonnegative())
    .optional(),
});

export const remoteProjectCheckpointSchema = remoteProjectHeadSchema.extend({
  transactionId: idSchema.optional(),
  createdAt: isoDateTimeSchema,
}) as unknown as z.ZodType<RemoteProjectCheckpoint>;

export const createProjectRequestSchema = z.strictObject({
  localProjectId: idSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  ledger: projectLedgerSchema,
});
export type CreateProjectRequest = z.infer<typeof createProjectRequestSchema>;

export type CommitRequest = Omit<RebasedChange, "commands">;
export const commitRequestSchema = z.strictObject({
  originalTransactionId: idSchema,
  transactionId: idSchema,
  baseRevision: revisionSchema,
  transaction: transactionSchema,
  resultingState: projectStateSchema,
  snapshotChecksum: z.string().min(1),
}) satisfies z.ZodType<CommitRequest>;

export const commitResponseSchema = z.strictObject({
  committedRevision: revisionSchema,
  wasDuplicate: z.boolean(),
});
export type CommitResponse = z.infer<typeof commitResponseSchema>;

const projectCommandSchema = jsonObjectSchema.refine(
  (command) => typeof command.type === "string" && command.type.length > 0,
  "A project command must have a type",
);

const preparedPushIdentitySchema = z.strictObject({
  transactionId: idSchema,
  baseRevision: revisionSchema,
  transactionChecksum: z.string().min(1),
  snapshotChecksum: z.string().min(1),
});

const pendingChangeContractSchema = z.strictObject({
  localTransactionId: idSchema,
  cloudBaseRevision: revisionSchema,
  commands: z.array(projectCommandSchema),
  namedRevision: jsonObjectSchema.optional(),
  metadata: jsonObjectSchema,
  preparedPush: preparedPushIdentitySchema.optional(),
});

const syncConflictSchema = z.strictObject({
  pendingTransactionId: idSchema,
  reason: z.enum(["same-object-changed", "replay-invalid", "revision-conflict"]),
  objectKeys: z.array(z.string()),
  remoteTransactionIds: z.array(idSchema),
  message: z.string(),
});

export const conflictResolutionRecordSchema = z.strictObject({
  type: z.literal("conflict.resolved"),
  resolutionId: idSchema,
  strategy: z.enum(["choose-remote", "reapply-local", "preserve-both-as-scenario"]),
  pendingChange: pendingChangeContractSchema,
  conflict: syncConflictSchema,
  actorId: idSchema,
  actorType: z.enum(["human", "agent"]),
  occurredAt: isoDateTimeSchema,
  projectRevisionBefore: revisionSchema,
  projectRevisionAfter: revisionSchema,
  resolutionTransactionId: idSchema.optional(),
  scenarioId: idSchema.optional(),
}) as unknown as z.ZodType<ConflictResolutionRecord>;

export const conflictResolutionResponseSchema = z.strictObject({
  wasDuplicate: z.boolean(),
});
export type ConflictResolutionResponse = z.infer<typeof conflictResolutionResponseSchema>;

export const syncClientRequestSchema = z.strictObject({
  lastPulledRevision: revisionSchema,
  lastPushedTransactionId: idSchema.optional(),
  clientName: z.string().min(1).optional(),
  platform: z.string().min(1).optional(),
});
export type SyncClientRequest = z.infer<typeof syncClientRequestSchema>;

export const blobDescriptorSchema = z.strictObject({
  sha256: sha256Schema,
  byteSize: z.number().int().nonnegative(),
  mediaType: z.string().min(1),
  createdAt: isoDateTimeSchema,
});
export type BlobDescriptor = z.infer<typeof blobDescriptorSchema>;

export const binaryBodySchema = z.instanceof(Uint8Array);
export const emptyResponseSchema = z.undefined();

export const userSchema = z.strictObject({
  id: idSchema,
  email: z.email(),
  name: z.string().min(1),
});
export type User = z.infer<typeof userSchema>;

export const organizationSchema = z.strictObject({
  id: idSchema,
  slug: z.string().min(1),
  name: z.string().min(1),
});
export type Organization = z.infer<typeof organizationSchema>;

export const organizationMembershipSchema = z.strictObject({
  id: idSchema,
  organizationId: idSchema,
  userId: idSchema,
  role: orgRoleSchema,
  createdAt: isoDateTimeSchema,
});
export type OrganizationMembership = z.infer<typeof organizationMembershipSchema>;

export const meResponseSchema = z.strictObject({
  user: userSchema,
  organizations: z.array(organizationSchema.extend({ role: orgRoleSchema })),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

export const projectsResponseSchema = z.strictObject({ projects: z.array(projectSummarySchema) });
export type ProjectsResponse = z.infer<typeof projectsResponseSchema>;
export const transactionsResponseSchema = z.strictObject({
  commits: z.array(remoteCommitSchema),
  headRevision: revisionSchema,
});
export type TransactionsResponse = z.infer<typeof transactionsResponseSchema>;
export const scenariosResponseSchema = z.strictObject({
  scenarios: z.array(scenarioIndexEntrySchema),
});
export type ScenariosResponse = z.infer<typeof scenariosResponseSchema>;
export const blobsResponseSchema = z.strictObject({ blobs: z.array(blobDescriptorSchema) });
export type BlobsResponse = z.infer<typeof blobsResponseSchema>;

const passwordSchema = z.string().min(8).max(256);
const organizationInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  slug: z
    .string()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "Use lowercase letters, digits and hyphens"),
});

/** One-time creation of the instance owner and the first organization. */
export const bootstrapRequestSchema = z.strictObject({
  token: z.string().min(1),
  email: z.email(),
  name: z.string().trim().min(1).max(200),
  password: passwordSchema,
  organization: organizationInputSchema,
});
export type BootstrapRequest = z.infer<typeof bootstrapRequestSchema>;

export const accountResponseSchema = z.strictObject({
  user: userSchema,
  organization: organizationSchema,
});
export type AccountResponse = z.infer<typeof accountResponseSchema>;

/** Organization owners and administrators invite by email. */
export const createInvitationRequestSchema = z.strictObject({
  email: z.email(),
  role: orgRoleSchema,
});
export type CreateInvitationRequest = z.infer<typeof createInvitationRequestSchema>;

export const invitationSchema = z.strictObject({
  id: idSchema,
  organizationId: idSchema,
  email: z.email(),
  role: orgRoleSchema,
  status: z.enum(["pending", "accepted", "rejected", "canceled"]),
  expiresAt: isoDateTimeSchema,
});
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationResponseSchema = z.strictObject({
  invitation: invitationSchema,
  /**
   * The invitation link, carrying its one-time secret. Returned only when the server has no
   * email, for the administrator to hand to the invitee; with email it goes only to the invitee.
   */
  url: z.url().optional(),
  emailSent: z.boolean(),
});
export type InvitationResponse = z.infer<typeof invitationResponseSchema>;

/** The one-time secret from an invitation link (`#token=...`). */
export const invitationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43,128}$/u);

/** An invitee without an account creates one for the invited email while accepting. */
export const invitationSignUpRequestSchema = z.strictObject({
  token: invitationTokenSchema,
  name: z.string().trim().min(1).max(200),
  password: passwordSchema,
});
export type InvitationSignUpRequest = z.infer<typeof invitationSignUpRequestSchema>;

/** A signed-in invitee whose account email matches the invitation accepts it with the link. */
export const invitationAcceptRequestSchema = z.strictObject({ token: invitationTokenSchema });
export type InvitationAcceptRequest = z.infer<typeof invitationAcceptRequestSchema>;

export type { LifecycleState, ProjectLedger } from "@ayrical-rf/project-core";
export type { RemoteCommit, RemoteProjectCheckpoint, RemoteProjectHead };
