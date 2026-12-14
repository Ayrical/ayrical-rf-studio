import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloudApiResource } from "@ayrical-rf/cloud-api";
import { mcp } from "@better-auth/mcp";
import { memoryAdapter } from "@better-auth/memory-adapter";
import { oauthDeviceAuthorization } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { afterEach, describe, expect, it } from "vitest";
import { deviceLogin, FileHostedAuthTokenCapability } from "../src/cloud.js";

const origin = "https://auth.test";
let directory: string;

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

describe.sequential("real Better Auth OAuth device flow", () => {
  it("registers a public client, redeems at oauth2/token, and refreshes as that client", async () => {
    directory = await mkdtemp(join(tmpdir(), "rfstudio-auth-"));
    const database = {
      user: [],
      session: [],
      account: [],
      verification: [],
      jwks: [],
      oauthClient: [],
      oauthClientAssertion: [],
      oauthAccessToken: [],
      oauthRefreshToken: [],
      oauthConsent: [],
      oauthResource: [],
      oauthClientResource: [],
      deviceCode: [],
    };
    const auth = betterAuth({
      baseURL: origin,
      secret: randomBytes(32).toString("hex"),
      database: memoryAdapter(database),
      emailAndPassword: { enabled: true },
      plugins: [
        jwt(),
        mcp({
          loginPage: "/sign-in",
          consentPage: "/consent",
          resource: `${origin}/mcp`,
          scopes: ["openid", "profile", "email", "offline_access", "mcp.hosted"],
          resources: [cloudApiResource(origin)],
          clientRegistrationDefaultResources: [cloudApiResource(origin)],
          allowDynamicClientRegistration: true,
          allowUnauthenticatedClientRegistration: true,
        }) as unknown as ReturnType<typeof jwt>,
        oauthDeviceAuthorization({
          verificationUri: "/device",
          interval: "1s",
        }) as unknown as ReturnType<typeof jwt>,
      ],
    });
    const paths: string[] = [];
    let transientTokenFailures = 1;
    const authFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const pathAndBody = `${new URL(request.url).pathname}:${await request.clone().text()}`;
      paths.push(pathAndBody);
      if (
        transientTokenFailures > 0 &&
        pathAndBody.startsWith("/api/auth/oauth2/token:") &&
        pathAndBody.includes("device_code")
      ) {
        transientTokenFailures -= 1;
        return new Response("bad gateway", { status: 502 });
      }
      return auth.handler(request);
    };
    const signup = await authFetch(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "CLI Tester",
        email: "cli@example.test",
        password: "password123",
      }),
    });
    expect(signup.status).toBe(200);
    const cookie = signup.headers.get("set-cookie");
    expect(cookie).toBeTruthy();

    const credentialPath = join(directory, "credentials.json");
    const capability = new FileHostedAuthTokenCapability(origin, {
      path: credentialPath,
      fetch: authFetch,
    });
    let announced!: { verificationUri: string; userCode: string };
    let releaseAnnouncement!: () => void;
    const announcement = new Promise<void>((resolve) => {
      releaseAnnouncement = resolve;
    });
    const login = deviceLogin(
      origin,
      capability,
      (value) => {
        announced = value;
        releaseAnnouncement();
      },
      authFetch,
    );
    await announcement;
    const sessionHeaders = { cookie: cookie ?? "" };
    const verify = await authFetch(
      `${origin}/api/auth/device?user_code=${encodeURIComponent(announced.userCode)}`,
      { headers: sessionHeaders },
    );
    expect(verify.status).toBe(200);
    const approve = await authFetch(`${origin}/api/auth/device/approve`, {
      method: "POST",
      headers: { ...sessionHeaders, "content-type": "application/json" },
      body: JSON.stringify({ userCode: announced.userCode }),
    });
    expect(approve.status).toBe(200);

    const tokens = await login;
    expect(tokens.clientId).toBeTruthy();
    expect(tokens.accessToken.split(".")).toHaveLength(3);
    const payload = JSON.parse(
      Buffer.from(tokens.accessToken.split(".")[1] ?? "", "base64url").toString("utf8"),
    ) as { aud?: string | string[] };
    expect(payload.aud).toBe(cloudApiResource(origin));
    expect(transientTokenFailures).toBe(0);
    expect(tokens.refreshToken).toBeTruthy();
    const refreshed = await capability.refresh(tokens);
    expect(refreshed.accessToken).not.toBe(tokens.accessToken);
    expect(refreshed.clientId).toBe(tokens.clientId);
    expect(refreshed.accessToken.split(".")).toHaveLength(3);
    expect(paths.some((value) => value.startsWith("/api/auth/oauth2/register:"))).toBe(true);
    expect(
      paths.some(
        (value) =>
          value.startsWith("/api/auth/oauth2/token:") &&
          value.includes("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"),
      ),
    ).toBe(true);
    expect(
      paths.some(
        (value) =>
          value.startsWith("/api/auth/oauth2/token:") && value.includes("grant_type=refresh_token"),
      ),
    ).toBe(true);
    expect(paths.some((value) => value.startsWith("/api/auth/device/token:"))).toBe(false);
    for (const value of paths.filter(
      (entry) =>
        entry.startsWith("/api/auth/device/code:") || entry.startsWith("/api/auth/oauth2/token:"),
    )) {
      expect(value).toContain(`resource=${encodeURIComponent(cloudApiResource(origin))}`);
    }

    let secondAnnouncement!: { userCode: string };
    const secondLogin = deviceLogin(
      origin,
      capability,
      (value) => {
        secondAnnouncement = value;
      },
      authFetch,
    );
    while (!secondAnnouncement) await new Promise((resolve) => setTimeout(resolve, 0));
    const secondVerify = await authFetch(
      `${origin}/api/auth/device?user_code=${encodeURIComponent(secondAnnouncement.userCode)}`,
      { headers: sessionHeaders },
    );
    expect(secondVerify.status).toBe(200);
    const secondApprove = await authFetch(`${origin}/api/auth/device/approve`, {
      method: "POST",
      headers: { ...sessionHeaders, "content-type": "application/json" },
      body: JSON.stringify({ userCode: secondAnnouncement.userCode }),
    });
    expect(secondApprove.status).toBe(200);
    expect((await secondLogin).clientId).toBe(tokens.clientId);
    expect(paths.filter((value) => value.startsWith("/api/auth/oauth2/register:")).length).toBe(1);

    let injectedUnknownClient = false;
    let invalidClientStatus: number | undefined;
    let invalidClientBody: unknown;
    const staleAtPollFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const body = await request.clone().text();
      if (
        !injectedUnknownClient &&
        new URL(request.url).pathname === "/api/auth/oauth2/token" &&
        body.includes("device_code")
      ) {
        injectedUnknownClient = true;
        database.oauthClient.splice(0);
        const response = await authFetch(request);
        invalidClientStatus = response.status;
        invalidClientBody = await response.clone().json();
        return response;
      }
      return authFetch(request);
    };
    const recoveredAnnouncements: Array<{ verificationUri: string; userCode: string }> = [];
    let releaseFirstRecoveryAnnouncement!: () => void;
    let releaseSecondRecoveryAnnouncement!: () => void;
    const firstRecoveryAnnouncement = new Promise<void>((resolve) => {
      releaseFirstRecoveryAnnouncement = resolve;
    });
    const secondRecoveryAnnouncement = new Promise<void>((resolve) => {
      releaseSecondRecoveryAnnouncement = resolve;
    });
    const recoveredLogin = deviceLogin(
      origin,
      capability,
      (value) => {
        recoveredAnnouncements.push(value);
        if (recoveredAnnouncements.length === 1) releaseFirstRecoveryAnnouncement();
        if (recoveredAnnouncements.length === 2) releaseSecondRecoveryAnnouncement();
      },
      staleAtPollFetch,
    );
    await firstRecoveryAnnouncement;
    const firstRecoveryCode = recoveredAnnouncements[0]?.userCode;
    expect(firstRecoveryCode).toBeTruthy();
    expect(
      await authFetch(
        `${origin}/api/auth/device?user_code=${encodeURIComponent(firstRecoveryCode ?? "")}`,
        { headers: sessionHeaders },
      ),
    ).toMatchObject({ status: 200 });
    expect(
      await authFetch(`${origin}/api/auth/device/approve`, {
        method: "POST",
        headers: { ...sessionHeaders, "content-type": "application/json" },
        body: JSON.stringify({ userCode: firstRecoveryCode }),
      }),
    ).toMatchObject({ status: 200 });

    await secondRecoveryAnnouncement;
    const secondRecoveryCode = recoveredAnnouncements[1]?.userCode;
    expect(secondRecoveryCode).toBeTruthy();
    expect(
      await authFetch(
        `${origin}/api/auth/device?user_code=${encodeURIComponent(secondRecoveryCode ?? "")}`,
        { headers: sessionHeaders },
      ),
    ).toMatchObject({ status: 200 });
    expect(
      await authFetch(`${origin}/api/auth/device/approve`, {
        method: "POST",
        headers: { ...sessionHeaders, "content-type": "application/json" },
        body: JSON.stringify({ userCode: secondRecoveryCode }),
      }),
    ).toMatchObject({ status: 200 });
    const recoveredTokens = await recoveredLogin;

    expect(invalidClientStatus).toBe(400);
    expect(invalidClientBody).toMatchObject({ error: "invalid_client" });
    expect(recoveredAnnouncements).toHaveLength(2);
    expect(recoveredTokens.clientId).not.toBe(tokens.clientId);
    expect(paths.filter((value) => value.startsWith("/api/auth/oauth2/register:")).length).toBe(2);

    const persisted = JSON.parse(await readFile(credentialPath, "utf8")) as Record<string, unknown>;
    expect(persisted).toMatchObject({ [origin]: { clientId: recoveredTokens.clientId } });
  }, 15_000);
});
