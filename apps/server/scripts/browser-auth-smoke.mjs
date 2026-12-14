import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { bootstrapLocalOwner, startLocalServer, stopLocalServer } from "./local-server.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(cwd, "../..");
const cli = process.env.RF_STUDIO_TEST_CLI ?? resolve(root, "apps/cli/dist/cli.js");
const artifactRoot = resolve(root, ".artifacts");
await mkdir(artifactRoot, { recursive: true });
const artifact = await mkdtemp(`${artifactRoot}/browser-auth-`);
const storage = resolve(artifact, "local-state");
const config = resolve(artifact, "cli-config");
const portServer = createServer();
await new Promise((done) => portServer.listen(0, "127.0.0.1", done));
const port = portServer.address().port;
await new Promise((done) => portServer.close(done));
const origin = `http://127.0.0.1:${port}`;
const resource = `${origin}/api`;
const bootstrap = randomBytes(24).toString("hex");
const email = "browser-smoke@example.org";
const password = "Local-smoke-password-430";
const userName = "Browser smoke admin";
const children = new Set();
let browser;
let server;
const evidence = { origin, nodeVersion: process.version, tests: [], errors: [] };

function cliCommand(args, configPath = config) {
  const child = spawn(process.execPath, [cli, ...args, "--server", origin, "--json"], {
    env: { ...process.env, XDG_CONFIG_HOME: configPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const outcome = new Promise((done, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => {
      children.delete(child);
      done({ code, stdout, stderr });
    });
  });
  return { child, outcome };
}
async function deviceLogin(page, accept) {
  const run = cliCommand(["login"], accept ? config : resolve(artifact, "denied-config"));
  const instruction = await new Promise((done, reject) => {
    let pending = "";
    const timeout = setTimeout(
      () => reject(new Error("CLI did not announce device authorization")),
      30_000,
    );
    run.child.stderr.on("data", (chunk) => {
      pending += chunk;
      for (const line of pending.split("\n")) {
        try {
          const value = JSON.parse(line);
          if (value.type === "device_authorization") {
            clearTimeout(timeout);
            done(value);
          }
        } catch {}
      }
    });
    run.child.on("exit", () => {
      clearTimeout(timeout);
      reject(new Error("CLI exited before device review"));
    });
  });
  await page.goto(instruction.verification_uri);
  if (!accept) await page.getByRole("heading", { name: "Connect a device" }).waitFor();
  else {
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  }
  const details = page.getByRole("region", { name: "Requested access" });
  await details.waitFor();
  assert((await details.textContent()).includes(instruction.user_code));
  assert((await details.textContent()).includes("offline_access"));
  assert((await details.textContent()).includes(resource));
  await page.screenshot({
    path: resolve(artifact, accept ? "device-review.png" : "device-deny.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: accept ? "Approve access" : "Deny access" }).click();
  await page.getByRole("status").waitFor();
  const result = await run.outcome;
  assert.equal(result.code === 0, accept);
  if (accept) assert.equal(JSON.parse(result.stdout).data.authenticated, true);
  evidence.tests.push(
    accept
      ? "Real CLI device login, browser sign-in/review/approve, token persisted"
      : "Real CLI device request denied in browser; CLI reports rejection",
  );
}
async function jsonFetch(path, body, headers = {}) {
  const tokenRequest = path.endsWith("/token");
  const response = await fetch(`${origin}${path}`, {
    method: "POST",
    headers: {
      "content-type": tokenRequest ? "application/x-www-form-urlencoded" : "application/json",
      ...headers,
    },
    body: tokenRequest ? new URLSearchParams(body) : JSON.stringify(body),
  });
  const value = await response.json();
  assert(response.ok, JSON.stringify(value));
  return value;
}

try {
  await readFile(cli);
  server = await startLocalServer({ port, origin, dataDir: storage, bootstrapToken: bootstrap });
  for (const alias of ["/consent/", "/Consent", "/SIGN-IN/", "/device//", "/%63onsent"]) {
    for (const method of ["GET", "HEAD"]) {
      const redirected = await fetch(`${origin}${alias}?state=a%2Bb`, {
        method,
        redirect: "manual",
      });
      assert.equal(redirected.status, 302);
      const location = redirected.headers.get("location");
      assert(location.endsWith("?state=a%2Bb"));
      const protectedPage = await fetch(new URL(location, origin), { method });
      assert(
        protectedPage.headers.get("content-security-policy").includes("frame-ancestors 'none'"),
      );
      assert.equal(protectedPage.headers.get("x-frame-options"), "DENY");
    }
  }
  evidence.tests.push(
    "GET/HEAD auth route aliases canonicalize to CSP-protected documents without altering query",
  );
  // Exercise the one-time bootstrap route, never a production account or direct user seeder.
  const { organization } = await bootstrapLocalOwner(origin, bootstrap, {
    email,
    name: userName,
    password,
    organization: { name: "Browser smoke", slug: "browser-smoke" },
  });
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {},
  );
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => evidence.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /Content Security Policy|Refused/.test(message.text()))
      evidence.errors.push(message.text());
  });
  await deviceLogin(page, true);
  const identity = await cliCommand(["whoami"]).outcome;
  assert.equal(identity.code, 0);
  assert.equal(JSON.parse(identity.stdout).data.user.email, email);
  evidence.tests.push("CLI whoami authenticates against real /api/v1/me");
  const appDocument = page.waitForResponse(
    (response) =>
      response.url() === `${origin}/app` && response.request().resourceType() === "document",
  );
  await page.goto(`${origin}/sign-in?return_to=%2Fapp`);
  assert.equal((await appDocument).headers()["content-security-policy"], undefined);
  await page.waitForURL(`${origin}/app`);
  evidence.tests.push("Signed-in return to product app loads a fresh document with its own CSP");
  await deviceLogin(page, false);
  const stored = JSON.parse(await readFile(resolve(config, "rfstudio/credentials.json"), "utf8"))[
    origin
  ];
  const forbidden = await fetch(`${origin}/api/v1/orgs/${organization.id}/invitations`, {
    method: "POST",
    headers: { authorization: `Bearer ${stored.accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ email: "invitee@example.org", role: "owner" }),
  });
  assert.equal(forbidden.status, 403);
  evidence.tests.push("Delegated device token of the owner cannot invite members");

  const clientName = '<img src=x onerror="alert(1)"> Untrusted client';
  const client = await jsonFetch("/api/auth/oauth2/register", {
    client_name: clientName,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    redirect_uris: ["https://client.example.org/callback"],
    scope: "openid profile mcp.hosted",
    application_type: "web",
  });
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const oauthContext = await browser.newContext();
  const oauthPage = await oauthContext.newPage();
  oauthPage.on("pageerror", (error) => evidence.errors.push(error.message));
  await oauthPage.route("https://client.example.org/callback**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Test OAuth callback</title><p>Callback reached</p>",
    }),
  );
  for (const accept of [true, false]) {
    const query = new URLSearchParams({
      client_id: client.client_id,
      response_type: "code",
      redirect_uri: "https://client.example.org/callback",
      scope: "openid profile mcp.hosted",
      resource,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: accept ? "approve-state" : "deny-state",
      prompt: "consent",
    });
    await oauthPage.goto(`${origin}/api/auth/oauth2/authorize?${query}`);
    if (accept) {
      await oauthPage.getByRole("region", { name: "Requested access" }).waitFor();
      await oauthPage.getByLabel("Email", { exact: true }).fill(email);
      await oauthPage.getByLabel("Password", { exact: true }).fill(password);
      await oauthPage.getByRole("button", { name: "Sign in", exact: true }).click();
    }
    await oauthPage.getByRole("heading", { name: "Authorize access", exact: true }).waitFor();
    const details = oauthPage.getByRole("region", { name: "Requested access" });
    await details.waitFor();
    assert((await details.textContent()).includes(clientName));
    assert((await details.textContent()).includes("https://client.example.org"));
    assert((await details.textContent()).includes("mcp.hosted"));
    assert.equal(await details.locator("img").count(), 0);
    await oauthPage.screenshot({
      path: resolve(artifact, accept ? "consent-review.png" : "consent-deny.png"),
      fullPage: true,
    });
    await oauthPage
      .getByRole("button", { name: accept ? "Approve access" : "Deny access" })
      .click();
    await oauthPage.waitForURL("https://client.example.org/callback**");
    const callback = new URL(oauthPage.url());
    assert.equal(callback.searchParams.get("state"), accept ? "approve-state" : "deny-state");
    if (accept) {
      const token = await jsonFetch("/api/auth/oauth2/token", {
        client_id: client.client_id,
        grant_type: "authorization_code",
        code: callback.searchParams.get("code"),
        redirect_uri: "https://client.example.org/callback",
        code_verifier: verifier,
        resource,
      });
      assert.equal(
        (
          await fetch(`${origin}/api/v1/me`, {
            headers: { authorization: `Bearer ${token.access_token}` },
          })
        ).status,
        200,
      );
    } else assert.equal(callback.searchParams.get("error"), "access_denied");
    evidence.tests.push(
      accept
        ? "OAuth sign-in preserves original PKCE/state/resource; reviewed consent issues real token"
        : "OAuth consent denial returns original state and access_denied",
    );
  }
  const badQuery = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: "https://attacker.example.org",
    sig: "forged",
    exp: "9999999999",
  });
  await oauthPage.goto(`${origin}/consent?${badQuery}`);
  await oauthPage.getByRole("alert").waitFor();
  assert.equal(await oauthPage.getByRole("button", { name: "Approve access" }).count(), 0);
  evidence.tests.push("Forged consent context exposes no approval control");
  assert.deepEqual(evidence.errors, []);
  evidence.ok = true;
  evidence.browser = await browser.version();
  await writeFile(resolve(artifact, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify({ ...evidence, artifactDirectory: artifact }, null, 2));
} finally {
  await browser?.close();
  for (const child of children) child.kill("SIGTERM");
  stopLocalServer(server);
  // Retain only screenshots and redacted evidence, never local account DBs or bearer credentials.
  for (const name of ["local-state", "cli-config", "denied-config"])
    await rm(resolve(artifact, name), { recursive: true, force: true });
}
