// Regression tests for the PR #548 adversarial review items 5 and 7: client addresses from
// trusted proxies only, and private, crash-clean storage.
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLIENT_IP_HEADER } from "../src/auth.js";
import { clientAddress, parseTrustedProxies } from "../src/client-address.js";
import { ConfigError, loadConfig } from "../src/config.js";
import { FileStore, writeFileAtomicSync } from "../src/files.js";
import { onPublicOrigin } from "../src/server.js";
import { ORIGIN, tempDataDir, testServer } from "./harness.js";

describe("client address (review item 5)", () => {
  const proxies = parseTrustedProxies("172.16.0.0/12, 10.0.0.5, fd00::/8");

  it("never believes X-Forwarded-For by default", () => {
    expect(clientAddress("203.0.113.9", "198.51.100.1", undefined)).toBe("203.0.113.9");
    expect(clientAddress("::ffff:203.0.113.9", null, undefined)).toBe("203.0.113.9");
  });

  it("believes the chain only from a trusted proxy, from the right", () => {
    // Untrusted peer: its header is ignored.
    expect(clientAddress("203.0.113.9", "198.51.100.1", proxies)).toBe("203.0.113.9");
    // Trusted proxy: the client it saw, not what the client prepended.
    expect(clientAddress("172.18.0.3", "1.2.3.4, 198.51.100.7", proxies)).toBe("198.51.100.7");
    expect(clientAddress("::ffff:172.18.0.3", "198.51.100.7, 10.0.0.5", proxies)).toBe(
      "198.51.100.7",
    );
    expect(clientAddress("172.18.0.3", "garbage", proxies)).toBe("172.18.0.3");
    expect(clientAddress("172.18.0.3", null, proxies)).toBe("172.18.0.3");
    expect(clientAddress("fd12::1", "2001:db8::1", proxies)).toBe("2001:db8::1");
    // Hops may carry a port, and IPv6 hops may be bracketed.
    expect(clientAddress("172.18.0.3", "198.51.100.7:4711", proxies)).toBe("198.51.100.7");
    expect(clientAddress("172.18.0.3", "[2001:db8::7]:4711", proxies)).toBe("2001:db8::7");
    expect(clientAddress("172.18.0.3", "[2001:db8::7]", proxies)).toBe("2001:db8::7");
    expect(clientAddress("172.18.0.3", "198.51.100.7, 10.0.0.5:80", proxies)).toBe("198.51.100.7");
    // An unparseable hop from a trusted proxy falls back to the proxy itself.
    expect(clientAddress("172.18.0.3", "[2001:db8::7]:x", proxies)).toBe("172.18.0.3");
  });

  it("refuses malformed proxy entries at startup", () => {
    for (const value of ["nonsense", "10.0.0.0/33", "10.0.0.0/8/1", "::1/129", "10.0.0.0/x"])
      expect(
        () =>
          loadConfig({
            RF_STUDIO_PUBLIC_URL: "http://localhost:8080",
            RF_STUDIO_DATA_DIR: tempDataDir(),
            RF_STUDIO_TRUSTED_PROXIES: value,
          }),
        value,
      ).toThrow(ConfigError);
  });

  it("replaces any inbound client address header and keys Better Auth on it", async () => {
    const inbound = new Request(`${ORIGIN}/api/auth/sign-in/email`, {
      headers: { [CLIENT_IP_HEADER]: "6.6.6.6", "x-forwarded-for": "6.6.6.6" },
    });
    expect(onPublicOrigin(inbound, ORIGIN, "203.0.113.9").headers.get(CLIENT_IP_HEADER)).toBe(
      "203.0.113.9",
    );
    expect(onPublicOrigin(inbound, ORIGIN).headers.get(CLIENT_IP_HEADER)).toBeNull();
    const server = await testServer();
    expect(server.auth.options.advanced?.ipAddress?.ipAddressHeaders).toEqual([CLIENT_IP_HEADER]);
  });
});

describe("storage hygiene (review item 7)", () => {
  it("creates private directories and files", () => {
    const dataDir = tempDataDir();
    const path = join(dataDir, "blobs", "org", "project", "a".repeat(64));
    writeFileAtomicSync(path, "bytes");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    for (const directory of ["blobs", "blobs/org", "blobs/org/project"])
      expect(statSync(join(dataDir, directory)).mode & 0o777, directory).toBe(0o700);
  });

  it("sweeps temp files a crash left behind, and nothing else", () => {
    const dataDir = tempDataDir();
    const project = join(dataDir, "checkpoints", "org", "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, ".tmp-left-behind"), "partial");
    writeFileSync(join(project, `${"b".repeat(64)}.json`), "{}");
    mkdirSync(join(dataDir, "blobs", "org"), { recursive: true });
    writeFileSync(join(dataDir, "blobs", "org", ".tmp-other"), "partial");
    const files = new FileStore(dataDir);
    expect(files.sweepTemporaryFiles()).toBe(2);
    expect(statSync(join(project, `${"b".repeat(64)}.json`)).isFile()).toBe(true);
    expect(files.sweepTemporaryFiles()).toBe(0);
  });

  it("lets the ledger choose checkpoint revisions", async () => {
    const server = await testServer();
    const check = server.db
      .prepare("SELECT sql FROM sqlite_master WHERE name='ledger_checkpoint'")
      .get() as { sql: string };
    expect(check.sql).not.toContain("% 100");
  });
});
