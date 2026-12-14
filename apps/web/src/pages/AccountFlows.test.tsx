import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionState } from "../session";
import { me } from "../test/fixtures";
import AcceptInvitation from "./AcceptInvitation";
import ForgotPassword from "./ForgotPassword";
import ResetPassword from "./ResetPassword";
import VerifyEmail from "./VerifyEmail";

const session = vi.hoisted(() => ({
  state: { status: "loading" } as SessionState,
  refresh: vi.fn(),
  forgetSession: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock("../session", () => ({ useSession: () => session }));
vi.mock("../api/auth", () => ({ signOut: session.signOut }));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function mount(element: React.ReactNode, path: string) {
  return render(<MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>);
}
const invitation = () => ({
  id: "invitation-1",
  email: me().user.email,
  role: "editor",
  organizationName: '<img src=x onerror="alert(1)">',
  inviterEmail: "owner@company.example",
  status: "pending",
  expiresAt: "2099-01-01T00:00:00.000Z",
});
beforeEach(() => {
  session.state = { status: "signed-in", me: me() };
  session.refresh.mockReset();
  session.forgetSession.mockReset();
  session.signOut.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("password recovery", () => {
  it("requests the fixed local callback and gives the same generic confirmation without account details", async () => {
    const fetch = vi.fn(async () =>
      json({ status: true, message: "Server text must not become account disclosure" }),
    );
    vi.stubGlobal("fetch", fetch);
    mount(<ForgotPassword />, "/forgot-password?redirectTo=https://evil.example");
    await userEvent.type(screen.getByLabelText("Email"), "unknown@company.example");
    await userEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByRole("status")).toHaveTextContent("If an account is eligible");
    expect(screen.queryByText(/Server text/)).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/request-password-reset",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        redirect: "error",
        body: JSON.stringify({
          email: "unknown@company.example",
          redirectTo: `${window.location.origin}/reset-password`,
        }),
      }),
    );
  });
  it("does not submit mismatched passwords or spend a reset token on GET", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mount(<ResetPassword />, "/reset-password?token=secret-token");
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("New password"), "a-secure-password");
    await userEvent.type(screen.getByLabelText("Confirm new password"), "different-password");
    await userEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("do not match");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("submits the token only after confirmation and removes password inputs after success", async () => {
    const fetch = vi.fn(async () => json({ status: true }));
    vi.stubGlobal("fetch", fetch);
    mount(<ResetPassword />, "/reset-password?token=secret-token&return_to=https://evil.example");
    await userEvent.type(screen.getByLabelText("New password"), "a-secure-password");
    await userEvent.type(screen.getByLabelText("Confirm new password"), "a-secure-password");
    await userEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Your password has been reset");
    expect(screen.queryByLabelText("New password")).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
    expect(fetch).toHaveBeenCalledWith(
      "/api/auth/reset-password",
      expect.objectContaining({
        body: JSON.stringify({ token: "secret-token", newPassword: "a-secure-password" }),
      }),
    );
  });
  it("accepts with the link secret from the fragment and drops it from the address", async () => {
    sessionStorage.clear();
    const fetch = vi.fn(async (path: string) =>
      json(path.includes("get-invitation") ? invitation() : { user: {}, organization: {} }, 201),
    );
    vi.stubGlobal("fetch", fetch);
    const secret = "S".repeat(43);
    mount(<AcceptInvitation />, `/accept-invitation?invitationId=invitation-1#token=${secret}`);
    await userEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation accepted");
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/v1/invitations/invitation-1/accept",
      expect.objectContaining({
        method: "POST",
        credentials: "same-origin",
        body: JSON.stringify({ token: secret }),
      }),
    );
    expect(fetch.mock.calls.some(([path]) => String(path).includes(secret))).toBe(false);
    sessionStorage.clear();
  });
  it.each([
    "/reset-password",
    "/reset-password?token=one&token=two",
    "/reset-password?token=one&error=INVALID_TOKEN",
  ])("never submits an ambiguous or failed link %s", (path) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mount(<ResetPassword />, path);
    expect(screen.getByRole("alert")).toHaveTextContent("invalid, expired, or already used");
    expect(screen.queryByRole("button")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("handles a consumed token without displaying raw server error text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ code: "INVALID_TOKEN", message: "secret server context" }, 400)),
    );
    mount(<ResetPassword />, "/reset-password?token=used");
    await userEvent.type(screen.getByLabelText("New password"), "a-secure-password");
    await userEvent.type(screen.getByLabelText("Confirm new password"), "a-secure-password");
    await userEvent.click(screen.getByRole("button", { name: "Reset password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already used");
    expect(screen.queryByText(/secret server/)).toBeNull();
  });
});

describe("verification results", () => {
  it("does not trust a success query as proof of verification", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(null)),
    );
    mount(<VerifyEmail />, "/verify-email?success=true&return_to=https://evil.example");
    expect(await screen.findByLabelText("Email")).toBeInTheDocument();
    expect(screen.queryByText("Your account email is verified.")).toBeNull();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  });
  it("shows confirmed verification from the current server session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ user: { email: me().user.email, emailVerified: true } })),
    );
    mount(<VerifyEmail />, "/verify-email");
    expect(await screen.findByText("Your account email is verified.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("provides a fixed-destination resend for expired verification links", async () => {
    const fetch = vi.fn(async (path: string) =>
      json(path.endsWith("get-session") ? null : { status: true }),
    );
    vi.stubGlobal("fetch", fetch);
    mount(<VerifyEmail />, "/verify-email?error=TOKEN_EXPIRED&callbackURL=https://evil.example");
    expect(await screen.findByRole("alert")).toHaveTextContent("invalid or expired");
    await userEvent.type(screen.getByLabelText("Email"), "person@company.example");
    await userEvent.click(screen.getByRole("button", { name: "Send verification link" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "If this account needs verification",
    );
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/auth/send-verification-email",
      expect.objectContaining({
        body: JSON.stringify({
          email: "person@company.example",
          callbackURL: `${window.location.origin}/verify-email`,
        }),
      }),
    );
  });
});

describe("invitation review", () => {
  it("keeps the original invitation through sign-in and never accepts while signed out", () => {
    session.state = { status: "signed-out" };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    expect(screen.getByRole("link", { name: "Sign in to review invitation" })).toHaveAttribute(
      "href",
      "/sign-in?return_to=%2Faccept-invitation%3FinvitationId%3Dinvitation-1",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("renders only server-verified escaped context and requires explicit acceptance", async () => {
    const fetch = vi.fn(async (path: string) =>
      json(path.includes("get-invitation") ? invitation() : { invitation: {}, member: {} }),
    );
    vi.stubGlobal("fetch", fetch);
    const { container } = mount(
      <AcceptInvitation />,
      "/accept-invitation?invitationId=invitation-1&organizationName=Forged",
    );
    expect(await screen.findByText(invitation().organizationName)).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Forged")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Accept invitation" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Invitation accepted");
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/auth/organization/accept-invitation",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ invitationId: "invitation-1" }),
      }),
    );
    expect(session.refresh).toHaveBeenCalledOnce();
  });
  it.each([
    "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION",
    "INVITATION_NOT_FOUND",
  ])("refuses an unreadable invitation: %s", async (code) => {
    const fetch = vi.fn(async () => json({ code, message: "private detail" }, 403));
    vi.stubGlobal("fetch", fetch);
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("private detail")).toBeNull();
  });
  it.each([
    { status: "accepted" },
    { expiresAt: "2000-01-01T00:00:00.000Z" },
    { id: "different" },
    { email: "another@company.example" },
  ])("cannot accept stale or mismatched context %j", async (patch) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ ...invitation(), ...patch })),
    );
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
  });
  it("offers verification before review without accepting automatically", async () => {
    const fetch = vi.fn(async (path: string) =>
      path.includes("get-invitation")
        ? json({ code: "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION" }, 403)
        : json({ status: true }),
    );
    vi.stubGlobal("fetch", fetch);
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    await userEvent.click(await screen.findByRole("button", { name: "Send verification link" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Verification link requested");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
  });
  it("retains the signed-in account when sign-out is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ code: "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION" }, 403)),
    );
    session.signOut.mockRejectedValue(new Error("refused"));
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    await screen.findByRole("alert");
    await userEvent.click(screen.getByRole("button", { name: "Use another account" }));
    await waitFor(() =>
      expect(screen.getByText("Sign-out could not be completed. Try again.")).toBeInTheDocument(),
    );
    expect(session.forgetSession).not.toHaveBeenCalled();
  });
  it("handles a race where a reviewed invitation is consumed before acceptance", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) =>
        path.includes("get-invitation")
          ? json(invitation())
          : json({ code: "INVITATION_NOT_FOUND" }, 400),
      ),
    );
    mount(<AcceptInvitation />, "/accept-invitation?invitationId=invitation-1");
    await userEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already used");
    expect(session.refresh).not.toHaveBeenCalled();
  });
});
