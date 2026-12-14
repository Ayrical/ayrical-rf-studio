// Regression tests for the PR #548 adversarial review: invitation takeover by ID (critical) and
// cross-organization squatting through a link-created account (high). Each attack request is the
// one that succeeded before the fix.
import { invitationResponseSchema, paths } from "@ayrical-rf/cloud-api";
import { describe, expect, it } from "vitest";
import type { MailTransport } from "../src/auth-email.js";
import { ORIGIN, testServer } from "./harness.js";

type Server = Awaited<ReturnType<typeof testServer>>;
const TOKEN = "bootstrap-token-0123456789";

function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify(body),
  };
}
function call(server: Server, path: string, init?: RequestInit) {
  return server.fetch(new Request(`${ORIGIN}${path}`, init));
}
async function signIn(server: Server, email: string, password: string): Promise<string> {
  const response = await call(server, "/api/auth/sign-in/email", post({ email, password }));
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}
function linkParts(url: string): { id: string; token: string } {
  const link = new URL(url);
  return {
    id: link.searchParams.get("invitationId") ?? "",
    token: new URLSearchParams(link.hash.slice(1)).get("token") ?? "",
  };
}
function membership(server: Server, email: string, orgId: string) {
  return server.db
    .prepare(
      "SELECT m.role FROM member m JOIN user u ON u.id = m.user_id WHERE lower(u.email)=lower(?) AND m.organization_id=?",
    )
    .get(email, orgId);
}
function invitationStatus(server: Server, id: string) {
  return (
    server.db.prepare("SELECT status FROM invitation WHERE id=?").get(id) as { status: string }
  ).status;
}

/** Bootstrapped server; the owner is the instance admin and owns `orgId`. */
async function bootstrapped(options: Parameters<typeof testServer>[0] = {}) {
  const server = await testServer({ bootstrapToken: TOKEN, ...options });
  const response = await call(
    server,
    paths.bootstrap,
    post({
      token: TOKEN,
      email: "owner@example.com",
      name: "Owner",
      password: "owner-password-1",
      organization: { name: "Org B", slug: "org-b" },
    }),
  );
  expect(response.status).toBe(201);
  const { organization } = (await response.json()) as { organization: { id: string } };
  const owner = await signIn(server, "owner@example.com", "owner-password-1");
  return { server, owner, orgId: organization.id };
}

async function invite(server: Server, cookie: string, orgId: string, email: string, role: string) {
  const response = await call(
    server,
    paths.organizationInvitations(orgId),
    post({ email, role }, { cookie }),
  );
  expect(response.status).toBe(201);
  return invitationResponseSchema.parse(await response.json());
}

async function signUp(server: Server, url: string | undefined, email: string, password: string) {
  if (!url) throw new Error("no link");
  const { id, token } = linkParts(url);
  const response = await call(
    server,
    paths.invitationSignUp(id),
    post({ token, name: email, password }),
  );
  expect(response.status).toBe(201);
  return signIn(server, email, password);
}

describe("invitation takeover by ID (review item 1, critical)", () => {
  it("a viewer can neither list nor claim a pending owner invitation", async () => {
    const { server, owner, orgId } = await bootstrapped();
    const viewerLink = await invite(server, owner, orgId, "viewer@example.com", "viewer");
    const viewer = await signUp(server, viewerLink.url, "viewer@example.com", "viewer-password-1");
    const ownerInvite = await invite(server, owner, orgId, "new-owner@example.com", "owner");

    // Listing invitations (IDs, addresses, roles) is for owners and admins only.
    for (const path of [
      `/api/auth/organization/list-invitations?organizationId=${orgId}`,
      `/api/auth/organization/get-full-organization?organizationId=${orgId}`,
      "/api/auth/organization/get-full-organization?organizationSlug=org-b",
      // Better Auth falls back to the session's active organization for an empty or missing ID.
      "/api/auth/organization/list-invitations?organizationId=",
      "/api/auth/organization/list-invitations",
      "/api/auth/organization/get-full-organization",
    ]) {
      if (path.endsWith("list-invitations?organizationId=")) {
        const active = await call(
          server,
          "/api/auth/organization/set-active",
          post({ organizationId: orgId }, { cookie: viewer }),
        );
        expect(active.status).toBe(200);
      }
      const listed = await call(server, path, { headers: { cookie: viewer } });
      expect(listed.status, path).toBe(403);
      expect(await listed.text(), path).not.toContain(ownerInvite.invitation.id);
    }
    const ambiguous = await call(
      server,
      `/api/auth/organization/list-invitations?organizationId=other&organizationId=${orgId}`,
      { headers: { cookie: viewer } },
    );
    expect(ambiguous.status).toBe(400);
    const ownerListing = await call(
      server,
      `/api/auth/organization/list-invitations?organizationId=${orgId}`,
      { headers: { cookie: owner } },
    );
    expect(ownerListing.status).toBe(200);

    // Even holding the ID, the viewer cannot claim it: the ID is not the credential.
    const id = ownerInvite.invitation.id;
    const attempts = [
      { name: "Taken over", password: "attacker-password-1" },
      { token: "A".repeat(43), name: "Taken over", password: "attacker-password-1" },
      { token: linkParts(viewerLink.url ?? "").token, name: "X", password: "attacker-password-1" },
    ];
    for (const body of attempts) {
      const response = await call(server, paths.invitationSignUp(id), post(body));
      expect([400, 404]).toContain(response.status);
    }
    expect(membership(server, "new-owner@example.com", orgId)).toBeUndefined();
    expect(invitationStatus(server, id)).toBe("pending");

    // The real link still works, once.
    const ownerCookie = await signUp(
      server,
      ownerInvite.url,
      "new-owner@example.com",
      "pw-new-owner-1",
    );
    expect(ownerCookie).not.toBe("");
    expect(membership(server, "new-owner@example.com", orgId)).toEqual({ role: "owner" });
  });

  it("creates invitations only through the route that issues the link secret", async () => {
    const { server, owner, orgId } = await bootstrapped();
    const direct = await call(
      server,
      "/api/auth/organization/invite-member",
      post(
        { email: "direct@example.com", role: "owner", organizationId: orgId },
        { cookie: owner },
      ),
    );
    expect(direct.status).toBe(403);
    expect(server.db.prepare("SELECT COUNT(*) AS n FROM invitation").get()).toEqual({ n: 0 });
  });
});

describe("cross-organization squatting (review item 2, high)", () => {
  it("a link-created account accepts exactly its own invitation, never another organization's by email", async () => {
    const { server, owner, orgId: orgB } = await bootstrapped();
    // The squatter administers org A and invites the victim's address into it.
    const created = await call(
      server,
      "/api/auth/organization/create",
      post({ name: "Org A", slug: "org-a" }, { cookie: owner }),
    );
    expect(created.status).toBe(200);
    const orgA = ((await created.json()) as { id: string }).id;
    const squatterLink = await invite(server, owner, orgA, "squatter@example.com", "admin");
    const squatter = await signUp(
      server,
      squatterLink.url,
      "squatter@example.com",
      "squatter-pw-1",
    );
    const victimToA = await invite(server, squatter, orgA, "victim@example.com", "viewer");
    // The squatter uses that link to create an account for the victim's address.
    const asVictim = await signUp(server, victimToA.url, "victim@example.com", "squatter-pw-2");
    expect(
      server.db.prepare("SELECT email_verified FROM user WHERE email='victim@example.com'").get(),
    ).toEqual({ email_verified: 0 });

    // Org B (a different organization) invites the real victim as an admin.
    const victimToB = await invite(server, owner, orgB, "victim@example.com", "admin");
    const orgBInvitation = victimToB.invitation.id;

    // Discovering, accepting or rejecting by email is refused without email delivery.
    const discovered = await call(server, "/api/auth/organization/list-user-invitations", {
      headers: { cookie: asVictim },
    });
    expect(discovered.status).toBe(403);
    expect(await discovered.text()).not.toContain(orgBInvitation);
    for (const path of ["/accept-invitation", "/reject-invitation"]) {
      const response = await call(
        server,
        `/api/auth/organization${path}`,
        post({ invitationId: orgBInvitation }, { cookie: asVictim }),
      );
      expect(response.status, path).toBe(403);
    }
    // The link route needs org B's own secret; org A's secret does not open it.
    for (const token of [linkParts(victimToA.url ?? "").token, "B".repeat(43)]) {
      const response = await call(
        server,
        paths.invitationAccept(orgBInvitation),
        post({ token }, { cookie: asVictim }),
      );
      expect(response.status).toBe(404);
    }
    expect(membership(server, "victim@example.com", orgB)).toBeUndefined();
    expect(invitationStatus(server, orgBInvitation)).toBe("pending");
  });

  it("lets an existing account accept with the link, for its own address, once", async () => {
    const { server, owner, orgId } = await bootstrapped();
    await server.auth.api.createUser({
      body: { email: "member@example.com", name: "Member", password: "member-password-1" },
    });
    await server.auth.api.createUser({
      body: { email: "other@example.com", name: "Other", password: "other-password-1" },
    });
    const member = await signIn(server, "member@example.com", "member-password-1");
    const other = await signIn(server, "other@example.com", "other-password-1");
    const link = await invite(server, owner, orgId, "member@example.com", "editor");
    const { id, token } = linkParts(link.url ?? "");
    const accept = (cookie: string, init: Record<string, string> = {}) =>
      call(server, paths.invitationAccept(id), post({ token }, { cookie, ...init }));

    expect((await accept(other)).status).toBe(403);
    expect(invitationStatus(server, id)).toBe("pending");
    expect((await accept(member, { origin: "https://attacker.example" })).status).toBe(403);
    expect((await accept(member)).status).toBe(201);
    expect(membership(server, "member@example.com", orgId)).toEqual({ role: "editor" });
    expect((await accept(member)).status).toBe(404);
  });
});

describe("invitation links with email", () => {
  it("sends the link only to the invitee and never returns it to the administrator", async () => {
    const sent: Array<{ to: string; text: string }> = [];
    const transport: MailTransport = {
      sendMail: async (message) => {
        sent.push(message);
        return { accepted: [message.to], rejected: [] };
      },
    };
    const { server, owner, orgId } = await bootstrapped({
      mail: { from: "Ayrical RF Studio <auth@example.com>", transport },
    });
    const created = await invite(server, owner, orgId, "invitee@example.com", "editor");
    expect(created).toMatchObject({ emailSent: true });
    expect(created.url).toBeUndefined();
    const emailed = sent.at(-1)?.text.match(/https?:\/\/\S+/u)?.[0];
    expect(sent.at(-1)?.to).toBe("invitee@example.com");
    // Delivered by email, the link proves the mailbox, so the new account is verified.
    await signUp(server, emailed, "invitee@example.com", "invitee-password-1");
    expect(
      server.db.prepare("SELECT email_verified FROM user WHERE email='invitee@example.com'").get(),
    ).toEqual({ email_verified: 1 });
    expect(membership(server, "invitee@example.com", orgId)).toEqual({ role: "editor" });
  });
});
