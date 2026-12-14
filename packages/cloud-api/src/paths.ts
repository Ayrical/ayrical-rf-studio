import { API_BASE_PATH } from "./constants.js";
import { INSTANCE_PATH } from "./instance.js";

function segment(value: string): string {
  return encodeURIComponent(value);
}

export const paths = {
  instance: INSTANCE_PATH,
  me: `${API_BASE_PATH}/me`,
  organizationProjects: (orgId: string) =>
    `${API_BASE_PATH}/orgs/${segment(orgId)}/projects` as const,
  project: (projectId: string) => `${API_BASE_PATH}/projects/${segment(projectId)}` as const,
  projectHead: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/head` as const,
  projectTransactions: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/transactions` as const,
  projectCommits: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/commits` as const,
  projectConflictResolutions: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/conflict-resolutions` as const,
  projectLatestCheckpoint: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/checkpoints/latest` as const,
  projectSyncClient: (projectId: string, clientId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/sync-clients/${segment(clientId)}` as const,
  projectScenarios: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/scenarios` as const,
  projectBlob: (projectId: string, sha256: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/blobs/${segment(sha256)}` as const,
  projectBlobs: (projectId: string) =>
    `${API_BASE_PATH}/projects/${segment(projectId)}/blobs` as const,
  organizationInvitations: (orgId: string) =>
    `${API_BASE_PATH}/orgs/${segment(orgId)}/invitations` as const,
  invitationSignUp: (invitationId: string) =>
    `${API_BASE_PATH}/invitations/${segment(invitationId)}/sign-up` as const,
  invitationAccept: (invitationId: string) =>
    `${API_BASE_PATH}/invitations/${segment(invitationId)}/accept` as const,
  bootstrap: `${API_BASE_PATH}/bootstrap`,
} as const;

export const routePatterns = {
  organizationProjects: `${API_BASE_PATH}/orgs/:orgId/projects`,
  project: `${API_BASE_PATH}/projects/:projectId`,
  projectHead: `${API_BASE_PATH}/projects/:projectId/head`,
  projectTransactions: `${API_BASE_PATH}/projects/:projectId/transactions`,
  projectCommits: `${API_BASE_PATH}/projects/:projectId/commits`,
  projectConflictResolutions: `${API_BASE_PATH}/projects/:projectId/conflict-resolutions`,
  projectLatestCheckpoint: `${API_BASE_PATH}/projects/:projectId/checkpoints/latest`,
  projectSyncClient: `${API_BASE_PATH}/projects/:projectId/sync-clients/:clientId`,
  projectScenarios: `${API_BASE_PATH}/projects/:projectId/scenarios`,
  projectBlob: `${API_BASE_PATH}/projects/:projectId/blobs/:sha256`,
  projectBlobs: `${API_BASE_PATH}/projects/:projectId/blobs`,
  organizationInvitations: `${API_BASE_PATH}/orgs/:orgId/invitations`,
  invitationSignUp: `${API_BASE_PATH}/invitations/:invitationId/sign-up`,
  invitationAccept: `${API_BASE_PATH}/invitations/:invitationId/accept`,
} as const;
