import { APIError } from "better-auth/api";
import { z } from "zod";

type EmailUser = { email: string; name: string };
type TokenEmail = { user: EmailUser; url: string; token: string };
type InvitationEmail = {
  id: string;
  email: string;
  organization: { name: string };
  /** The invitation link's one-time secret. */
  token: string;
};

type FailureStage =
  | "config"
  | "tokenlink"
  | "providerrequest"
  | "providerstatus"
  | "providerreceipt";

/** The subset of a nodemailer transport the server uses; tests substitute their own. */
export interface MailTransport {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
  }): Promise<{ accepted?: unknown[]; rejected?: unknown[] }>;
}

export interface MailSettings {
  from: string;
  transport: MailTransport;
}

function unavailable(stage: FailureStage, providerStatus?: number): never {
  console.error("Authentication email delivery failed", {
    stage,
    ...(providerStatus === undefined ? {} : { providerStatus }),
  });
  // Never include provider responses, recipient addresses, credentials or action URLs in errors.
  throw new APIError("SERVICE_UNAVAILABLE", {
    code: "AUTH_EMAIL_UNAVAILABLE",
    message: "Email delivery could not be confirmed. Try again later.",
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character] ?? character;
  });
}

/** A sender header value: `Name <address>` or a bare address, one line. */
export function validSender(from: string): boolean {
  if (!from || from !== from.trim() || /[\r\n]/u.test(from)) return false;
  const sender = from.match(/^[^<>]+ <([^<>]+)>$/u)?.[1] ?? from;
  return z.email().safeParse(sender).success;
}

function accepted(recipient: unknown, to: string): boolean {
  const address =
    typeof recipient === "object" && recipient !== null && "address" in recipient
      ? (recipient as { address: unknown }).address
      : recipient;
  return typeof address === "string" && address.toLowerCase() === to.toLowerCase();
}

/**
 * Account email for Better Auth. Email is optional (ADR 0008): without mail settings every send
 * is a no-op, invitations are handed out as links by administrators, and password resets are an
 * administrator action. Better Auth owns tokens and recipients; links are rebuilt here so a
 * caller-supplied callback URL never reaches an inbox.
 */
export function createAuthEmail(options: { publicUrl: string; mail?: MailSettings }) {
  const mail = options.mail;

  function origin(): string {
    let url: URL;
    try {
      url = new URL(options.publicUrl);
    } catch {
      return unavailable("config");
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.origin !== options.publicUrl ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:"))
    )
      unavailable("config");
    return url.origin;
  }

  function tokenUrl(kind: "reset-password" | "verify-email", data: TokenEmail): string {
    if (!/^[A-Za-z0-9_.-]{1,16384}$/u.test(data.token)) unavailable("tokenlink");
    const base = origin();
    let supplied: URL;
    try {
      supplied = new URL(data.url);
    } catch {
      return unavailable("tokenlink");
    }
    const path = `/api/auth/${kind}${kind === "reset-password" ? `/${data.token}` : ""}`;
    if (
      supplied.origin !== base ||
      supplied.username ||
      supplied.password ||
      supplied.hash ||
      supplied.pathname !== path ||
      (kind === "verify-email" &&
        (supplied.searchParams.getAll("token").length !== 1 ||
          supplied.searchParams.get("token") !== data.token))
    )
      unavailable("tokenlink");
    // Caller callback URLs are never forwarded to an email. Keep account actions on known pages.
    const target = new URL(path, base);
    if (kind === "verify-email") target.searchParams.set("token", data.token);
    target.searchParams.set("callbackURL", `${base}/${kind}`);
    return target.href;
  }

  /**
   * The invitation link. The secret rides in the fragment, which browsers never send to a server
   * or put in a Referer header; the accept page reads it locally.
   */
  function invitationUrl(id: string, token: string): string {
    if (!id || id.length > 256 || !/^[A-Za-z0-9_-]{43,128}$/u.test(token)) unavailable("tokenlink");
    const url = new URL("/accept-invitation", origin());
    url.searchParams.set("invitationId", id);
    url.hash = `token=${token}`;
    return url.href;
  }

  async function send(to: string, subject: string, explanation: string, url: string) {
    if (mail === undefined) return;
    if (!validSender(mail.from) || !z.email().safeParse(to).success) unavailable("config");
    let receipt: { accepted?: unknown[]; rejected?: unknown[] };
    try {
      receipt = await mail.transport.sendMail({
        from: mail.from,
        to,
        subject,
        text: `${explanation}\n\n${url}\n\nIf you did not request this, you can ignore this email.`,
        html: `<p>${escapeHtml(explanation)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(subject)}</a></p><p>If you did not request this, you can ignore this email.</p>`,
      });
    } catch (error) {
      const status = (error as { responseCode?: unknown }).responseCode;
      if (typeof status === "number") unavailable("providerstatus", status);
      unavailable("providerrequest");
    }
    if (
      !Array.isArray(receipt?.accepted) ||
      !receipt.accepted.some((recipient) => accepted(recipient, to)) ||
      (Array.isArray(receipt.rejected) && receipt.rejected.length > 0)
    )
      unavailable("providerreceipt");
  }

  return {
    /** Whether invitations, resets and verification links are actually delivered by email. */
    enabled: mail !== undefined,
    invitationUrl,
    sendResetPassword: async (data: TokenEmail) =>
      send(
        data.user.email,
        "Reset your Ayrical RF Studio password",
        "Use this link to choose a new password for your Ayrical RF Studio account.",
        tokenUrl("reset-password", data),
      ),
    sendVerificationEmail: async (data: TokenEmail) =>
      send(
        data.user.email,
        "Verify your Ayrical RF Studio email",
        "Confirm that you own this email address for your Ayrical RF Studio account.",
        tokenUrl("verify-email", data),
      ),
    sendInvitationEmail: async (data: InvitationEmail) => {
      const url = invitationUrl(data.id, data.token);
      await send(
        data.email,
        "Review your Ayrical RF Studio invitation",
        `You have been invited to join ${data.organization.name}. Open this link to review and accept the invitation. It works once, for this email address only; do not forward it.`,
        url,
      );
    },
  };
}

export type AuthEmail = ReturnType<typeof createAuthEmail>;

/** SMTP delivery for `RF_STUDIO_SMTP_URL` (smtp:// or smtps://, credentials in the URL). */
export async function createSmtpTransport(url: string): Promise<MailTransport> {
  const nodemailer = await import("nodemailer");
  return nodemailer.createTransport({
    url,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  } as Parameters<typeof nodemailer.createTransport>[0]);
}
