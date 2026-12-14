import { randomBytes } from "node:crypto";
import { invitationResponseSchema, paths } from "@ayrical-rf/cloud-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailTransport } from "../src/auth-email.js";
import { ORIGIN as origin, seed, testServer } from "./harness.js";

const password = "initial-password-123";
const from = "Ayrical RF Studio <auth@example.test>";
type Message = Parameters<MailTransport["sendMail"]>[0];
type Server = Awaited<ReturnType<typeof testServer>>;
let server: Server;
let sendMail: ReturnType<typeof vi.fn<MailTransport["sendMail"]>>;
let messages: Message[];
let owner: { id: string; email: string };
let cookie: string;

function post(path: string, body: unknown, session = cookie, target = server) {
  return target.fetch(
    new Request(`${origin}/api/auth${path}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(session ? { cookie: session } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}
function get(path: string, session = cookie, target = server) {
  return target.fetch(
    new Request(new URL(path, origin).href, { headers: session ? { cookie: session } : {} }),
  );
}
/** Accounts are created by an administrator; Better Auth's admin API leaves them unverified. */
async function createUser(email: string, target = server) {
  return (await target.auth.api.createUser({ body: { name: email, email, password } })).user;
}
async function login(email: string, secret = password, target = server) {
  const response = await post("/sign-in/email", { email, password: secret }, "", target);
  expect(response.status).toBe(200);
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}
/** Invitations are created only through the server route that issues the link secret. */
function invite(orgId: string, email: string, role: string, session = cookie, target = server) {
  return target.fetch(
    new Request(`${origin}${paths.organizationInvitations(orgId)}`, {
      method: "POST",
      headers: { cookie: session, origin, "content-type": "application/json" },
      body: JSON.stringify({ email, role }),
    }),
  );
}
function linkSecret(link: URL): string {
  return new URLSearchParams(link.hash.slice(1)).get("token") ?? "";
}
function emailLink() {
  const link = messages.at(-1)?.text.match(/https?:\/\/\S+/u)?.[0];
  if (!link) throw new Error("No captured email action link");
  return new URL(link);
}
function count(sql: string, ...params: string[]) {
  return (server.db.prepare(sql).get(...params) as { count: number }).count;
}
function organization(id: string, name: string, target = server) {
  seed(target.db, {
    organizations: [{ id, name, slug: id }],
    members: [{ orgId: id, userId: owner.id, role: "owner" }],
  });
  return id;
}

beforeEach(async () => {
  messages = [];
  sendMail = vi.fn<MailTransport["sendMail"]>(async (message) => {
    messages.push(message);
    return { accepted: [message.to], rejected: [] };
  });
  server = await testServer({ mail: { from, transport: { sendMail } } });
  owner = await createUser("owner@example.test");
  cookie = await login(owner.email);
});
afterEach(() => vi.restoreAllMocks());

describe("real Better Auth account email routes", () => {
  it("keeps recovery generic, consumes reset tokens once, and revokes existing sessions", async () => {
    const known = await post(
      "/request-password-reset",
      { email: owner.email, redirectTo: `${origin}/reset-password` },
      "",
    );
    const unknown = await post(
      "/request-password-reset",
      { email: "unknown@example.test", redirectTo: `${origin}/reset-password` },
      "",
    );
    expect(known.status).toBe(200);
    expect(await unknown.json()).toEqual(await known.json());
    expect(messages).toHaveLength(1);
    expect(messages[0]?.to).toBe(owner.email);
    const redirect = await get(emailLink().href, "");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("cache-control")).toBe("no-store");
    expect(redirect.headers.get("referrer-policy")).toBe("no-referrer");
    const location = new URL(redirect.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(`${origin}/reset-password`);
    const token = location.searchParams.get("token");
    const updated = await post(
      "/reset-password",
      { token, newPassword: "replacement-password-456" },
      "",
    );
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ status: true });
    expect(await (await get("/api/auth/get-session")).json()).toBeNull();
    const reused = await post("/reset-password", { token, newPassword: "must-not-work-789" }, "");
    expect(reused.status).toBe(400);
    expect(await reused.json()).toMatchObject({ code: "INVALID_TOKEN" });
    expect((await post("/sign-in/email", { email: owner.email, password }, "")).status).toBe(401);
    await login(owner.email, "replacement-password-456");
    expect(server.db.prepare("SELECT id FROM user WHERE email='unknown@example.test'").get()).toBe(
      undefined,
    );
  });

  it("refuses expired resets and foreign callbacks while keeping signup disabled", async () => {
    const signUp = await post(
      "/sign-up/email",
      { email: "signup@example.test", name: "No", password },
      "",
    );
    expect(signUp.status).toBe(400);
    expect(count("SELECT COUNT(*) AS count FROM user WHERE email='signup@example.test'")).toBe(0);
    const foreign = await post(
      "/request-password-reset",
      { email: owner.email, redirectTo: "https://attacker.example/reset" },
      "",
    );
    expect(foreign.status).toBe(403);
    expect(messages).toHaveLength(0);
    await post(
      "/request-password-reset",
      { email: owner.email, redirectTo: `${origin}/reset-password` },
      "",
    );
    const link = emailLink();
    server.db
      .prepare("UPDATE verification SET expires_at=1 WHERE identifier LIKE 'reset-password:%'")
      .run();
    const redirect = await get(link.href, "");
    expect(new URL(redirect.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "INVALID_TOKEN",
    );
    const reset = await post(
      "/reset-password",
      { token: link.pathname.split("/").at(-1), newPassword: randomBytes(32).toString("hex") },
      "",
    );
    expect(reset.status).toBe(400);
    await login(owner.email);
  });

  it("verifies only a valid email token, does not auto-sign-in, and keeps unverified password access", async () => {
    // The administrator-created, unverified owner already signed in in beforeEach.
    const session = () => server.auth.api.getSession({ headers: new Headers({ cookie }) });
    expect((await session())?.user.emailVerified).toBe(false);
    expect(messages).toHaveLength(0);
    const sent = await post("/send-verification-email", {
      email: owner.email,
      callbackURL: `${origin}/verify-email`,
    });
    expect(sent.status).toBe(200);
    const link = emailLink();
    expect(link.searchParams.get("callbackURL")).toBe(`${origin}/verify-email`);
    const forged = new URL(link);
    forged.searchParams.set("token", `${link.searchParams.get("token")}tampered`);
    const refused = await get(forged.href, "");
    expect(new URL(refused.headers.get("location") ?? "").searchParams.get("error")).toBe(
      "INVALID_TOKEN",
    );
    expect((await session())?.user.emailVerified).toBe(false);
    const verified = await get(link.href, "");
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toBe(`${origin}/verify-email`);
    expect(verified.headers.get("set-cookie")).toBeNull();
    expect((await session())?.user.emailVerified).toBe(true);
    expect(await (await get("/api/auth/get-session", "")).json()).toBeNull();
  });

  it("requires verified recipient ownership before an emailed invitation is accepted", async () => {
    const orgId = organization("invited-network", "Invited network");
    const recipient = await createUser("invited@example.test");
    const invitationResponse = await invite(orgId, recipient.email, "editor");
    expect(invitationResponse.status).toBe(201);
    const created = invitationResponseSchema.parse(await invitationResponse.json());
    // With email, the link and its secret go only to the invitee's mailbox.
    expect(created).toMatchObject({ emailSent: true });
    expect(created.url).toBeUndefined();
    const invitation = created.invitation;
    expect(messages.at(-1)?.to).toBe(recipient.email);
    expect(emailLink().origin).toBe(origin);
    expect(emailLink().pathname).toBe("/accept-invitation");
    expect(emailLink().searchParams.get("invitationId")).toBe(invitation.id);
    expect(linkSecret(emailLink())).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const path = `/api/auth/organization/get-invitation?id=${invitation.id}`;
    expect((await get(path, "")).status).toBe(401);
    expect(await (await get(path)).json()).toMatchObject({
      code: "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION",
    });
    const recipientCookie = await login(recipient.email);
    expect(await (await get(path, recipientCookie)).json()).toMatchObject({
      code: "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION",
    });
    const unverified = await post(
      "/organization/accept-invitation",
      { invitationId: invitation.id },
      recipientCookie,
    );
    expect(unverified.status).toBe(403);
    expect(await unverified.json()).toMatchObject({
      code: "EMAIL_VERIFICATION_REQUIRED_BEFORE_ACCEPTING_OR_REJECTING_INVITATION",
    });
    expect(
      server.db.prepare("SELECT status FROM invitation WHERE id=?").get(invitation.id),
    ).toEqual({ status: "pending" });
    expect(count("SELECT COUNT(*) AS count FROM member WHERE user_id=?", recipient.id)).toBe(0);
    await post(
      "/send-verification-email",
      { email: recipient.email, callbackURL: `${origin}/verify-email` },
      recipientCookie,
    );
    await get(emailLink().href, "");
    expect(await (await get(path, recipientCookie)).json()).toMatchObject({
      id: invitation.id,
      email: recipient.email,
      organizationName: "Invited network",
      role: "editor",
    });
    const accept = () =>
      post("/organization/accept-invitation", { invitationId: invitation.id }, recipientCookie);
    expect((await accept()).status).toBe(200);
    expect((await accept()).status).toBe(400);
    expect((await get(path, recipientCookie)).status).toBe(400);
    expect(
      server.db
        .prepare("SELECT role FROM member WHERE user_id=? AND organization_id=?")
        .all(recipient.id, orgId),
    ).toEqual([{ role: "editor" }]);
  });

  it("does not acknowledge invitation delivery or grant membership when the provider refuses the send", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const orgId = organization("email-failure", "Email failure");
    sendMail.mockRejectedValue(
      Object.assign(new Error("private provider diagnostic"), { responseCode: 554 }),
    );
    // Inviting the same address again resends (with a fresh link secret).
    const send = () => invite(orgId, "new@example.test", "editor");
    const response = await send();
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "internal" } });
    expect(JSON.stringify(body)).not.toContain("private provider diagnostic");
    expect(logged.mock.calls).toEqual([
      ["Authentication email delivery failed", { stage: "providerstatus", providerStatus: 554 }],
    ]);
    expect(count("SELECT COUNT(*) AS count FROM member WHERE organization_id=?", orgId)).toBe(1);
    // Better Auth persists the pending invitation before calling the sender; an explicit resend can recover it.
    expect(
      server.db.prepare("SELECT status FROM invitation WHERE organization_id=?").all(orgId),
    ).toEqual([{ status: "pending" }]);
    expect(count("SELECT COUNT(*) AS count FROM user WHERE email='new@example.test'")).toBe(0);
    expect((await send()).status).toBe(500);
    // A transport that answers without accepting the recipient is not a delivery either.
    sendMail.mockResolvedValue({ accepted: [], rejected: ["new@example.test"] });
    expect((await send()).status).toBe(500);
    sendMail.mockImplementation(async (message) => ({ accepted: [message.to], rejected: [] }));
    expect((await send()).status).toBe(201);
    expect(count("SELECT COUNT(*) AS count FROM invitation WHERE organization_id=?", orgId)).toBe(
      1,
    );
    expect(count("SELECT COUNT(*) AS count FROM member WHERE organization_id=?", orgId)).toBe(1);
  });

  it("isolates invitation failure handling from concurrent recovery and preserves the shared context", async () => {
    const orgId = organization("concurrent", "Concurrent");
    const sharedContext = await server.auth.$context;
    const originalAwait = sharedContext.runInBackgroundOrAwait;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let started!: () => void;
    let release!: () => void;
    const invitationStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const finishInvitation = new Promise<void>((resolve) => {
      release = resolve;
    });
    sendMail.mockImplementation(async (message) => {
      if (message.subject === "Review your Ayrical RF Studio invitation") {
        started();
        await finishInvitation;
      }
      throw new Error("private failure");
    });
    const inviting = invite(orgId, "concurrent@example.test", "editor");
    await invitationStarted;
    try {
      const recovery = await post("/request-password-reset", { email: owner.email }, "");
      expect(recovery.status).toBe(200);
      expect((await server.auth.$context).runInBackgroundOrAwait).toBe(originalAwait);
    } finally {
      release();
    }
    expect((await inviting).status).toBe(500);
    expect(logged.mock.calls).toEqual([
      ["Authentication email delivery failed", { stage: "providerrequest" }],
      ["Authentication email delivery failed", { stage: "providerrequest" }],
    ]);
    await expect(
      server.auth.api.createInvitation({
        headers: new Headers({ cookie, origin }),
        body: { organizationId: orgId, email: "direct@example.test", role: "editor" },
      }),
    ).rejects.toMatchObject({ statusCode: 503, body: { code: "AUTH_EMAIL_UNAVAILABLE" } });
    expect((await server.auth.$context).runInBackgroundOrAwait).toBe(originalAwait);
    expect(count("SELECT COUNT(*) AS count FROM member WHERE organization_id=?", orgId)).toBe(1);
  });

  it("keeps public known/unknown responses identical during email failure without logging private data", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    sendMail.mockRejectedValue(new Error("private recipient, token, and provider diagnostic"));
    const headerValues = (headers: Headers) => {
      const values: Record<string, string> = {};
      headers.forEach((value, key) => {
        values[key] = value;
      });
      return values;
    };
    for (const path of ["/request-password-reset", "/send-verification-email"]) {
      const known = await post(path, { email: owner.email }, "");
      const unknown = await post(path, { email: "unknown@example.test" }, "");
      expect(known.status).toBe(200);
      expect(unknown.status).toBe(200);
      expect(await known.json()).toEqual(await unknown.json());
      expect(headerValues(known.headers)).toEqual(headerValues(unknown.headers));
    }
    // Each attempted send emits one classification; recovery must not duplicate it or expose it publicly.
    expect(logged.mock.calls).toEqual([
      ["Authentication email delivery failed", { stage: "providerrequest" }],
      ["Authentication email delivery failed", { stage: "providerrequest" }],
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(owner.email);
  });
});

describe("account routes without email", () => {
  it("hands the link to the administrator; only its secret accepts, never the address", async () => {
    server = await testServer();
    owner = await createUser("owner@example.test");
    cookie = await login(owner.email);
    const orgId = organization("no-mail", "No mail");
    const recipient = await createUser("invited@example.test");
    const created = await invite(orgId, recipient.email, "reviewer");
    expect(created.status).toBe(201);
    const { invitation, url, emailSent } = invitationResponseSchema.parse(await created.json());
    expect(emailSent).toBe(false);
    const link = new URL(url ?? "");
    expect(link.searchParams.get("invitationId")).toBe(invitation.id);
    expect(sendMail).not.toHaveBeenCalled();
    // Password reset by email is unavailable; nothing is sent and the response stays generic.
    expect(
      (
        await post(
          "/request-password-reset",
          { email: owner.email, redirectTo: `${origin}/reset-password` },
          "",
        )
      ).status,
    ).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
    const recipientCookie = await login(recipient.email);
    expect(
      (await server.auth.api.getSession({ headers: new Headers({ cookie: recipientCookie }) }))
        ?.user.emailVerified,
    ).toBe(false);
    // Accepting by matching address proves nothing without email, so Better Auth's route is shut.
    const byAddress = await post(
      "/organization/accept-invitation",
      { invitationId: invitation.id },
      recipientCookie,
    );
    expect(byAddress.status).toBe(403);
    expect(
      server.db.prepare("SELECT status FROM invitation WHERE id=?").get(invitation.id),
    ).toEqual({ status: "pending" });
    const accepted = await server.fetch(
      new Request(`${origin}${paths.invitationAccept(invitation.id)}`, {
        method: "POST",
        headers: { cookie: recipientCookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ token: linkSecret(link) }),
      }),
    );
    expect(accepted.status).toBe(201);
    expect(
      server.db
        .prepare("SELECT role FROM member WHERE user_id=? AND organization_id=?")
        .all(recipient.id, orgId),
    ).toEqual([{ role: "reviewer" }]);
    expect(
      server.db.prepare("SELECT status FROM invitation WHERE id=?").get(invitation.id),
    ).toEqual({ status: "accepted" });
  });
});
