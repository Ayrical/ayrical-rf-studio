import type {
  CreateProjectRequest,
  Principal,
  ProjectSummary,
  RemoteProjectHead,
} from "@ayrical-rf/cloud-api";
import type { LedgerStore } from "./ledger.js";
import type { CloudRepository } from "./repository.js";
import { submissionIdentity } from "./submission.js";

/** The gate shared by `POST /orgs/:orgId/projects` and the account MCP `create_project`. */
export async function requireProjectCreation(
  repository: CloudRepository,
  userId: string,
  orgId: string,
): Promise<void> {
  await repository.requireOrganizationRole(userId, orgId, "editor");
}

/**
 * Validate the uploaded ledger by full replay and register it in the organization. Callers run
 * {@link requireProjectCreation} first. Registration and history commit atomically.
 */
export function registerCloudProject(
  ledger: LedgerStore,
  orgId: string,
  principal: Principal,
  input: CreateProjectRequest,
): Promise<{ summary: ProjectSummary; head: RemoteProjectHead }> {
  return ledger.create(
    orgId,
    {
      localProjectId: input.localProjectId,
      name: input.name,
      ...(input.description === undefined ? {} : { description: input.description }),
    },
    input.ledger,
    submissionIdentity(principal),
  );
}
