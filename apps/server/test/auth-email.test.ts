import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthEmail, type MailTransport } from "../src/auth-email.js";

const origin = "https://studio.example.test";
const from = "Ayrical RF Studio <auth@example.test>";
const smtpPassword = "smtp-password-never-real";
const user = { email: "recipient@example.test", name: "User" };
const token = "private-token";
const LINK_SECRET = "s".repeat(43);
const reset = {
  user,
  token,
  url: `${origin}/api/auth/reset-password/${token}?callbackURL=https%3A%2F%2Fevil.example%2F`,
};
type Message = Parameters<MailTransport["sendMail"]>[0];
let messages: Message[];
let sendMail: ReturnType<typeof vi.fn<MailTransport["sendMail"]>>;

/** A nodemailer-shaped transport that accepts every recipient unless a test overrides it. */
function mailer(options: { publicUrl?: string; from?: string } = {}) {
  return createAuthEmail({
    publicUrl: options.publicUrl ?? origin,
    mail: { from: options.from ?? from, transport: { sendMail } },
  });
}
function link(message: Message | undefined, pattern = /https?:\/\/\S+/u): URL {
  const match = message?.text.match(pattern)?.[0];
  if (!match) throw new Error("No link in the captured message");
  return new URL(match);
}

beforeEach(() => {
  messages = [];
  sendMail = vi.fn<MailTransport["sendMail"]>(async (message) => {
    messages.push(message);
    return { accepted: [message.to], rejected: [] };
  });
});
afterEach(() => vi.restoreAllMocks());

describe("account mail boundary", () => {
  it("does nothing and reports email as disabled without mail settings", async () => {
    const email = createAuthEmail({ publicUrl: origin });
    expect(email.enabled).toBe(false);
    await expect(email.sendResetPassword(reset)).resolves.toBeUndefined();
    await expect(
      email.sendVerificationEmail({
        user,
        token,
        url: `${origin}/api/auth/verify-email?token=${token}`,
      }),
    ).resolves.toBeUndefined();
    await expect(
      email.sendInvitationEmail({
        id: "invite",
        email: user.email,
        organization: { name: "Org" },
        token: LINK_SECRET,
      }),
    ).resolves.toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
    // The invitation link is still produced on the public origin for administrators to hand out,
    // with its one-time secret in the fragment, which browsers never send to a server.
    expect(email.invitationUrl("invite", LINK_SECRET)).toBe(
      `${origin}/accept-invitation?invitationId=invite#token=${LINK_SECRET}`,
    );
    expect(mailer().enabled).toBe(true);
  });

  it("sends through the configured transport and pins token links to known same-origin callbacks", async () => {
    const email = mailer();
    await email.sendResetPassword(reset);
    await email.sendVerificationEmail({
      user,
      token,
      url: `${origin}/api/auth/verify-email?token=${token}&callbackURL=https%3A%2F%2Fevil.example%2F`,
    });
    expect(messages).toHaveLength(2);
    for (const [index, message] of messages.entries()) {
      expect(message.to).toBe(user.email);
      expect(message.from).toBe(from);
      expect(message.text).not.toContain("evil.example");
      expect(message.html).not.toContain("evil.example");
      const action = link(message, /https:\/\/\S+/u);
      expect(action.origin).toBe(origin);
      expect(action.searchParams.get("callbackURL")).toBe(
        `${origin}/${index ? "verify-email" : "reset-password"}`,
      );
      expect(index ? action.searchParams.get("token") : action.pathname.split("/").at(-1)).toBe(
        token,
      );
    }
  });

  it("escapes attacker-controlled organization names and encodes invitation IDs in one query value", async () => {
    await mailer().sendInvitationEmail({
      id: 'invite&next="https://evil.example"',
      email: user.email,
      organization: { name: "<img src=x onerror=\"bad()\"> & 'Network'" },
      token: LINK_SECRET,
    });
    const message = messages[0];
    expect(message?.html).toContain(
      "&lt;img src=x onerror=&quot;bad()&quot;&gt; &amp; &#39;Network&#39;",
    );
    expect(message?.html).not.toContain("<img");
    const invitation = link(message, /https:\/\/studio\.example\.test\/\S+/u);
    expect(invitation.pathname).toBe("/accept-invitation");
    expect([...invitation.searchParams.keys()]).toEqual(["invitationId"]);
    expect(invitation.searchParams.get("invitationId")).toBe('invite&next="https://evil.example"');
    expect(invitation.hash).toBe(`#token=${LINK_SECRET}`);
    expect(message?.text).toContain("do not forward it");
  });

  it("refuses an invitation link without a well-formed secret", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const token of ["", "short", `${LINK_SECRET}#x`, `${LINK_SECRET} `])
      await expect(
        mailer().sendInvitationEmail({
          id: "invite",
          email: user.email,
          organization: { name: "Org" },
          token,
        }),
      ).rejects.toMatchObject({ body: { code: "AUTH_EMAIL_UNAVAILABLE" } });
    expect(messages).toHaveLength(0);
  });

  it("refuses incorrect origins, token substitutions and malformed account-action URLs before sending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const data of [
      { ...reset, url: reset.url.replace(origin, "https://evil.example") },
      { ...reset, url: reset.url.replace("/reset-password/", "/other/") },
      { ...reset, token: "different" },
      { ...reset, token: "bad\ntoken" },
      { ...reset, url: `${reset.url}#secret` },
      { ...reset, url: reset.url.replace("https://", "https://user:password@") },
    ])
      await expect(mailer().sendResetPassword(data)).rejects.toMatchObject({
        body: { code: "AUTH_EMAIL_UNAVAILABLE" },
      });
    await expect(
      mailer().sendVerificationEmail({
        user,
        token,
        url: `${origin}/api/auth/verify-email?token=${token}&token=other`,
      }),
    ).rejects.toMatchObject({ body: { code: "AUTH_EMAIL_UNAVAILABLE" } });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("requires a valid one-line sender and permits HTTP only for local development", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const override of [
      { from: "" },
      { from: "bad\r\nBcc: other@example.test" },
      { from: "Ayrical RF Studio <auth@example.test>\nBcc: other@example.test" },
      { from: "not-an-email" },
      { from: " auth@example.test" },
      { publicUrl: "http://studio.example.test" },
      { publicUrl: `${origin}/path` },
    ])
      await expect(mailer(override).sendResetPassword(reset)).rejects.toMatchObject({
        body: { code: "AUTH_EMAIL_UNAVAILABLE" },
      });
    expect(sendMail).not.toHaveBeenCalled();
    const local = "http://localhost:8080";
    await mailer({ publicUrl: local, from: "auth@example.test" }).sendResetPassword({
      ...reset,
      url: reset.url.replace(origin, local),
    });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("classifies configuration, token, provider and receipt failures without reflecting secrets", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const secret = `${user.email} ${smtpPassword} ${reset.url}`;
    const failing = (error: unknown) => {
      sendMail.mockRejectedValueOnce(error);
      return mailer().sendResetPassword(reset);
    };
    const receipt = (value: unknown) => {
      sendMail.mockResolvedValueOnce(value as Awaited<ReturnType<MailTransport["sendMail"]>>);
      return mailer().sendResetPassword(reset);
    };
    const cases = [
      { stage: "config", send: () => mailer({ from: secret }).sendResetPassword(reset) },
      {
        stage: "config",
        send: () => mailer({ publicUrl: `invalid ${secret}` }).sendResetPassword(reset),
      },
      { stage: "tokenlink", send: () => mailer().sendResetPassword({ ...reset, url: secret }) },
      { stage: "providerrequest", send: () => failing(new Error(secret)) },
      {
        stage: "providerrequest",
        send: () => failing(Object.assign(new Error(secret), { code: "ECONNREFUSED" })),
      },
      {
        stage: "providerrequest",
        send: () => failing(Object.assign(new Error(secret), { responseCode: "550" })),
      },
      {
        stage: "providerstatus",
        providerStatus: 535,
        send: () =>
          failing(Object.assign(new Error(secret), { responseCode: 535, response: secret })),
      },
      {
        stage: "providerstatus",
        providerStatus: 550,
        send: () => failing(Object.assign(new Error(secret), { responseCode: 550 })),
      },
      { stage: "providerreceipt", send: () => receipt({}) },
      { stage: "providerreceipt", send: () => receipt(undefined) },
      { stage: "providerreceipt", send: () => receipt({ accepted: [], rejected: [] }) },
      { stage: "providerreceipt", send: () => receipt({ accepted: ["other@example.test"] }) },
      {
        stage: "providerreceipt",
        send: () => receipt({ accepted: [user.email], rejected: ["other@example.test"] }),
      },
      { stage: "providerreceipt", send: () => receipt({ accepted: user.email }) },
      { stage: "providerreceipt", send: () => receipt({ private: secret }) },
    ];
    for (const { send, ...diagnostic } of cases) {
      logged.mockClear();
      await expect(send()).rejects.toMatchObject({
        body: {
          code: "AUTH_EMAIL_UNAVAILABLE",
          message: "Email delivery could not be confirmed. Try again later.",
        },
      });
      expect(logged.mock.calls).toEqual([["Authentication email delivery failed", diagnostic]]);
      for (const privateValue of [user.email, smtpPassword, reset.url, token])
        expect(JSON.stringify(logged.mock.calls)).not.toContain(privateValue);
    }
  });

  it("accepts nodemailer address objects and case-insensitive recipients as receipts", async () => {
    sendMail.mockResolvedValueOnce({ accepted: [{ address: user.email.toUpperCase() }] });
    await expect(mailer().sendResetPassword(reset)).resolves.toBeUndefined();
    sendMail.mockResolvedValueOnce({ accepted: [user.email], rejected: [] });
    await expect(mailer().sendResetPassword(reset)).resolves.toBeUndefined();
  });

  it("refuses a malformed recipient before calling the transport", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      mailer().sendResetPassword({
        ...reset,
        user: { ...user, email: "a@b.test\r\nBcc: x@y.test" },
      }),
    ).rejects.toMatchObject({ body: { code: "AUTH_EMAIL_UNAVAILABLE" } });
    expect(sendMail).not.toHaveBeenCalled();
  });
});
