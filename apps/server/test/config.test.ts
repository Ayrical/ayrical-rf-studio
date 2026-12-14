import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parsePublicUrl } from "../src/config.js";
import { tempDataDir } from "./harness.js";

const SECRET = "an-operator-supplied-auth-secret-of-32+";

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    RF_STUDIO_PUBLIC_URL: "https://rfstudio.example.com",
    RF_STUDIO_DATA_DIR: tempDataDir(),
    RF_STUDIO_AUTH_SECRET: SECRET,
    ...overrides,
  };
}

describe("public URL", () => {
  it("accepts https origins and plain http only on loopback", () => {
    for (const [input, origin] of [
      ["https://rfstudio.example.com", "https://rfstudio.example.com"],
      ["https://rfstudio.example.com/", "https://rfstudio.example.com"],
      ["https://RfStudio.Example.com:8443", "https://rfstudio.example.com:8443"],
      ["http://localhost:8080", "http://localhost:8080"],
      ["http://127.0.0.1", "http://127.0.0.1"],
      ["http://[::1]:3000", "http://[::1]:3000"],
    ])
      expect(parsePublicUrl(input)).toBe(origin);
  });

  it("refuses missing, relative, non-origin, credentialed and insecure public URLs", () => {
    for (const input of [
      undefined,
      "",
      "rfstudio.example.com",
      "/relative",
      "https://rfstudio.example.com/app",
      "https://rfstudio.example.com/?next=x",
      "https://rfstudio.example.com/#x",
      "https://user:password@rfstudio.example.com",
      "http://rfstudio.example.com",
      "http://localhost.attacker.example",
      "http://10.0.0.5:8080",
      "ftp://localhost",
    ])
      expect(() => parsePublicUrl(input), String(input)).toThrow(ConfigError);
    expect(() => loadConfig(env({ RF_STUDIO_PUBLIC_URL: undefined }))).toThrow(
      /RF_STUDIO_PUBLIC_URL is required/u,
    );
  });
});

describe("loadConfig", () => {
  it("applies defaults and resolves directories", () => {
    const dataDir = tempDataDir();
    const config = loadConfig(
      env({ RF_STUDIO_DATA_DIR: dataDir, RF_STUDIO_WEB_DIR: "./web-dist" }),
    );
    expect(config).toEqual({
      publicUrl: "https://rfstudio.example.com",
      dataDir,
      host: "0.0.0.0",
      port: 8080,
      authSecret: SECRET,
      webDir: resolve("./web-dist"),
      orgStorageQuotaBytes: 10 * 1024 * 1024 * 1024,
    });
    expect(config).not.toHaveProperty("bootstrapToken");
    expect(config).not.toHaveProperty("smtp");
    const custom = loadConfig(
      env({ HOST: "127.0.0.1", PORT: "9000", RF_STUDIO_ORG_STORAGE_QUOTA_BYTES: "1024" }),
    );
    expect(custom).toMatchObject({ host: "127.0.0.1", port: 9000, orgStorageQuotaBytes: 1024 });
    for (const PORT of ["abc", "-1", "1.5"])
      expect(() => loadConfig(env({ PORT })), PORT).toThrow(ConfigError);
    expect(() => loadConfig(env({ RF_STUDIO_ORG_STORAGE_QUOTA_BYTES: "lots" }))).toThrow(
      ConfigError,
    );
  });

  it("creates a missing data directory", () => {
    const dataDir = join(tempDataDir(), "nested", "data");
    loadConfig(env({ RF_STUDIO_DATA_DIR: dataDir }));
    expect(statSync(dataDir).isDirectory()).toBe(true);
  });

  it("uses an explicit auth secret without writing one, and refuses a short one", () => {
    const dataDir = tempDataDir();
    expect(loadConfig(env({ RF_STUDIO_DATA_DIR: dataDir })).authSecret).toBe(SECRET);
    expect(existsSync(join(dataDir, "secrets"))).toBe(false);
    expect(() => loadConfig(env({ RF_STUDIO_AUTH_SECRET: "too-short" }))).toThrow(
      /at least 32 characters/u,
    );
  });

  it("generates the auth secret once into the data directory, readable only by the server", () => {
    const dataDir = tempDataDir();
    const first = loadConfig(
      env({ RF_STUDIO_DATA_DIR: dataDir, RF_STUDIO_AUTH_SECRET: undefined }),
    );
    const file = join(dataDir, "secrets", "auth-secret");
    expect(first.authSecret.length).toBeGreaterThanOrEqual(32);
    expect(readFileSync(file, "utf8")).toBe(`${first.authSecret}\n`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, "secrets")).mode & 0o077).toBe(0);
    // Restarts reuse it: rotating the secret would sign every user out.
    const again = loadConfig(env({ RF_STUDIO_DATA_DIR: dataDir, RF_STUDIO_AUTH_SECRET: "" }));
    expect(again.authSecret).toBe(first.authSecret);
    // Separate data directories get independent secrets.
    expect(loadConfig(env({ RF_STUDIO_AUTH_SECRET: undefined })).authSecret).not.toBe(
      first.authSecret,
    );
  });

  it("refuses a persisted auth secret that is too short", () => {
    const dataDir = tempDataDir();
    mkdirSync(join(dataDir, "secrets"));
    writeFileSync(join(dataDir, "secrets", "auth-secret"), "short\n");
    expect(() =>
      loadConfig(env({ RF_STUDIO_DATA_DIR: dataDir, RF_STUDIO_AUTH_SECRET: undefined })),
    ).toThrow(/at least 32 characters/u);
  });

  it("accepts an optional bootstrap token of at least 16 characters", () => {
    expect(loadConfig(env({ RF_STUDIO_BOOTSTRAP_TOKEN: "" }))).not.toHaveProperty("bootstrapToken");
    expect(loadConfig(env({ RF_STUDIO_BOOTSTRAP_TOKEN: "x".repeat(16) })).bootstrapToken).toBe(
      "x".repeat(16),
    );
    expect(() => loadConfig(env({ RF_STUDIO_BOOTSTRAP_TOKEN: "x".repeat(15) }))).toThrow(
      /at least 16 characters/u,
    );
  });

  it("requires SMTP URL and sender together, with an smtp scheme", () => {
    const smtp = {
      RF_STUDIO_SMTP_URL: "smtps://user:pass@mail.example.com:465",
      RF_STUDIO_EMAIL_FROM: "Ayrical RF Studio <auth@example.com>",
    };
    expect(loadConfig(env(smtp)).smtp).toEqual({
      url: smtp.RF_STUDIO_SMTP_URL,
      from: smtp.RF_STUDIO_EMAIL_FROM,
    });
    expect(
      loadConfig(env({ ...smtp, RF_STUDIO_SMTP_URL: "smtp://mail.example.com:587" })).smtp,
    ).toEqual({ url: "smtp://mail.example.com:587", from: smtp.RF_STUDIO_EMAIL_FROM });
    for (const partial of [
      { RF_STUDIO_SMTP_URL: smtp.RF_STUDIO_SMTP_URL },
      { RF_STUDIO_EMAIL_FROM: smtp.RF_STUDIO_EMAIL_FROM },
      { ...smtp, RF_STUDIO_EMAIL_FROM: "" },
    ])
      expect(() => loadConfig(env(partial))).toThrow(
        /both RF_STUDIO_SMTP_URL and RF_STUDIO_EMAIL_FROM/u,
      );
    for (const url of ["https://mail.example.com", "mail.example.com:587"])
      expect(() => loadConfig(env({ ...smtp, RF_STUDIO_SMTP_URL: url })), url).toThrow(
        /smtp:\/\/ or smtps:\/\//u,
      );
  });
});
