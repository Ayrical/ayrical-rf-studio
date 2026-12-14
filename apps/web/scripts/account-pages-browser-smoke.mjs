/** Built UI qualification with local auth fixtures. No provider, mailbox, or remote service calls. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const dist = resolve(root, "apps/web/dist");
const { chromium } = createRequire(resolve(root, "apps/server/package.json"))("playwright");
await readFile(resolve(dist, "index.html"));
await mkdir(resolve(root, ".artifacts"), { recursive: true });
const artifact = await mkdtemp(resolve(root, ".artifacts/account-pages-"));
const contentTypes = {
  ".js": "application/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".html": "text/html",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    const asset =
      path.startsWith("/assets/") || path === "/favicon.svg" || path === "/ridge-link.webp";
    const file = resolve(dist, `.${asset ? path : "/index.html"}`);
    assert(file.startsWith(`${dist}/`));
    response.setHeader("content-type", contentTypes[extname(file)] ?? "application/octet-stream");
    // Match the existing strict auth document policy; actual server headers need integration proof.
    response.setHeader(
      "content-security-policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const user = {
  id: "user:account-smoke",
  email: "account-smoke@example.org",
  name: "Local fixture",
};
const invitation = {
  id: "invitation-smoke",
  email: user.email,
  role: "editor",
  organizationName: '<img src=x onerror="alert(1)">',
  inviterEmail: "owner@example.org",
  status: "pending",
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const evidence = {
  kind: "built-ui-local-api-fixtures",
  realEmailDelivery: false,
  realBackendQualified: false,
  cases: [],
  errors: [],
};
let browser;
let signedIn = false,
  verified = false,
  invitationError,
  resetError;
const writes = [];
try {
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  evidence.browser = browser.version();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    serviceWorkers: "block",
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    let status = 200,
      body;
    const data = request.method() === "POST" ? request.postDataJSON() : undefined;
    if (request.method() === "POST") writes.push({ path: url.pathname, data });
    switch (url.pathname) {
      case "/api/v1/instance":
        body = { kind: "rfstudio-server", apiVersion: "v1" };
        break;
      case "/api/v1/me":
        status = signedIn ? 200 : 401;
        body = signedIn
          ? { user, organizations: [] }
          : { error: { code: "unauthorized", message: "Sign in" } };
        break;
      case "/api/auth/get-session":
        body = signedIn ? { user: { ...user, emailVerified: verified } } : null;
        break;
      case "/api/auth/request-password-reset":
        assert.equal(data.redirectTo, `${origin}/reset-password`);
        body = { status: true };
        break;
      case "/api/auth/reset-password":
        status = resetError ? 400 : 200;
        body = resetError ? { code: "INVALID_TOKEN" } : { status: true };
        break;
      case "/api/auth/send-verification-email":
        assert.equal(data.callbackURL, `${origin}/verify-email`);
        body = { status: true };
        break;
      case "/api/auth/organization/get-invitation":
        status = invitationError ? 403 : 200;
        body = invitationError ? { code: invitationError } : invitation;
        break;
      case "/api/auth/organization/accept-invitation":
        assert.equal(data.invitationId, invitation.id);
        body = { invitation: { ...invitation, status: "accepted" }, member: {} };
        break;
      default:
        status = 404;
        body = {};
    }
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => evidence.errors.push(error.message));
  const passed = (name) => evidence.cases.push({ name, passed: true });
  await page.goto(origin);
  await page.getByRole("link", { name: "Sign in", exact: true }).waitFor();
  await page.getByRole("link", { name: "Get the CLI" }).click();
  assert.equal(new URL(page.url()).hash, "#cli");
  passed("Hosted landing page offers sign-in and CLI instructions");
  await page.goto(`${origin}/forgot-password?redirectTo=https://untrusted.example`);
  await page.getByLabel("Email", { exact: true }).fill("unknown@example.org");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await page.getByRole("status").filter({ hasText: "If an account is eligible" }).waitFor();
  await page.screenshot({ path: resolve(artifact, "reset-request.png"), fullPage: true });
  passed("Generic reset confirmation and fixed callback in built UI");
  await page.goto(`${origin}/reset-password?token=synthetic-reset`);
  const beforeReset = writes.length;
  await page.getByLabel("New password", { exact: true }).fill("Synthetic-new-password");
  await page.getByLabel("Confirm new password", { exact: true }).fill("Mismatch-password");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "do not match" }).waitFor();
  assert.equal(writes.length, beforeReset);
  await page.getByLabel("Confirm new password", { exact: true }).fill("Synthetic-new-password");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "password has been reset" }).waitFor();
  assert.equal(new URL(page.url()).search, "");
  passed("Reset requires matching confirmation and clears the token URL after acknowledgement");
  resetError = true;
  await page.goto(`${origin}/reset-password?token=synthetic-used`);
  await page.getByLabel("New password", { exact: true }).fill("Synthetic-new-password");
  await page.getByLabel("Confirm new password", { exact: true }).fill("Synthetic-new-password");
  await page.getByRole("button", { name: "Reset password", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "already used" }).waitFor();
  passed("Consumed reset token fails visibly");
  await page.goto(`${origin}/verify-email?success=true`);
  await page.getByLabel("Email", { exact: true }).waitFor();
  assert.equal(await page.getByText("Your account email is verified.").count(), 0);
  passed("Forged verification success cannot confirm an account");
  await page.goto(`${origin}/accept-invitation?invitationId=${invitation.id}`);
  const signIn = page.getByRole("link", { name: "Sign in to review invitation" });
  await signIn.waitFor();
  assert.equal(
    await signIn.getAttribute("href"),
    `/sign-in?return_to=${encodeURIComponent(`/accept-invitation?invitationId=${invitation.id}`)}`,
  );
  passed("Signed-out invitation preserves its local sign-in return path");
  signedIn = true;
  const beforeReview = writes.length;
  await page.reload();
  await page.getByText(invitation.organizationName, { exact: true }).waitFor();
  assert.equal(await page.locator("main img").count(), 0);
  assert.equal(writes.length, beforeReview);
  await page.screenshot({ path: resolve(artifact, "invitation-review.png"), fullPage: true });
  await page.getByRole("button", { name: "Accept invitation", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Invitation accepted" }).waitFor();
  passed("Escaped server context and explicit invitation acceptance");
  invitationError = "YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION";
  await page.reload();
  await page.getByRole("alert").filter({ hasText: "another account" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "Accept invitation", exact: true }).count(),
    0,
  );
  passed("Wrong signed-in email cannot accept");
  invitationError = "EMAIL_VERIFICATION_REQUIRED_FOR_INVITATION";
  await page.reload();
  await page.getByRole("button", { name: "Send verification link" }).click();
  await page.getByRole("status").filter({ hasText: "Verification link requested" }).waitFor();
  passed("Unverified invitation offers fixed-callback verification without acceptance");
  verified = true;
  await page.goto(`${origin}/verify-email`);
  await page.getByText("Your account email is verified.").waitFor();
  passed("Verification success comes from server session state");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/forgot-password`);
  await page.getByLabel("Email", { exact: true }).waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: resolve(artifact, "forgot-password-mobile.png"), fullPage: true });
  passed("Recovery form fits mobile viewport under strict auth CSP");
  assert.deepEqual(evidence.errors, []);
  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  evidence.failure = error.message;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await writeFile(resolve(artifact, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`Built account UI evidence: ${artifact}`);
}
