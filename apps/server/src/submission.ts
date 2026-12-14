import type { Principal } from "@ayrical-rf/cloud-api";

export type SubmissionIdentity = Pick<Principal, "userId" | "kind" | "clientId">;

/** Only verified identity reaches the ledger; the request body never names the submitter. */
export function submissionIdentity(principal: Principal): SubmissionIdentity {
  return {
    userId: principal.userId,
    kind: principal.kind,
    ...(principal.clientId === undefined ? {} : { clientId: principal.clientId }),
  };
}
