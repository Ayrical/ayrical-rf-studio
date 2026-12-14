import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { BlockList } from "node:net";
import { join, resolve } from "node:path";
import { parseTrustedProxies } from "./client-address.js";

/** Operator configuration, read once at startup from the environment. */
export interface ServerConfig {
  /** Public origin users and clients reach, e.g. https://rfstudio.example.com. No path. */
  publicUrl: string;
  /** Holds the SQLite database, blobs, checkpoints, and the generated auth secret. */
  dataDir: string;
  host: string;
  port: number;
  /** Signs sessions and encrypts Better Auth secrets. Generated into the data dir if unset. */
  authSecret: string;
  /** One-time owner bootstrap token. Bootstrap is refused when unset. */
  bootstrapToken?: string;
  /** Built web client (apps/web/dist). Without it only the API and MCP are served. */
  webDir?: string;
  /** Outbound mail. Without it, administrators hand out invitation links themselves. */
  smtp?: { url: string; from: string };
  /** Per-organization blob storage cap. */
  orgStorageQuotaBytes: number;
  /** Reverse proxies whose X-Forwarded-For is believed. Unset: none, the TCP peer is the client. */
  trustedProxies?: BlockList;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEFAULT_ORG_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * The public origin. HTTPS is required except on loopback: session cookies must stay `Secure`,
 * and the OAuth/MCP issuer must be the origin clients actually use.
 */
export function parsePublicUrl(value: string | undefined): string {
  if (!value)
    throw new ConfigError(
      "RF_STUDIO_PUBLIC_URL is required (for example https://rfstudio.example.com)",
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError("RF_STUDIO_PUBLIC_URL must be an absolute URL");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password)
    throw new ConfigError(
      "RF_STUDIO_PUBLIC_URL must be an origin with no path, query, or credentials",
    );
  const loopback = LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
    throw new ConfigError(
      "RF_STUDIO_PUBLIC_URL must use https; plain http is accepted only for localhost. Put the server behind a TLS proxy (see docs/self-hosting.md).",
    );
  return url.origin;
}

function integer(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new ConfigError(`${name} must be a nonnegative integer`);
  return parsed;
}

/** Read or create the persistent auth secret. Rotating it signs every user out. */
function persistentAuthSecret(dataDir: string): string {
  const directory = join(dataDir, "secrets");
  const file = join(directory, "auth-secret");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const secret = randomBytes(32).toString("base64url");
  writeFileSync(file, `${secret}\n`, { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return secret;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const publicUrl = parsePublicUrl(env.RF_STUDIO_PUBLIC_URL);
  const dataDir = resolve(env.RF_STUDIO_DATA_DIR || "./data");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const authSecret = env.RF_STUDIO_AUTH_SECRET || persistentAuthSecret(dataDir);
  if (authSecret.length < 32)
    throw new ConfigError("RF_STUDIO_AUTH_SECRET must be at least 32 characters");
  const bootstrapToken = env.RF_STUDIO_BOOTSTRAP_TOKEN || undefined;
  if (bootstrapToken !== undefined && bootstrapToken.length < 16)
    throw new ConfigError("RF_STUDIO_BOOTSTRAP_TOKEN must be at least 16 characters");
  const smtpUrl = env.RF_STUDIO_SMTP_URL || undefined;
  const from = env.RF_STUDIO_EMAIL_FROM || undefined;
  if ((smtpUrl === undefined) !== (from === undefined))
    throw new ConfigError("Set both RF_STUDIO_SMTP_URL and RF_STUDIO_EMAIL_FROM, or neither");
  if (smtpUrl !== undefined && !/^smtps?:\/\//u.test(smtpUrl))
    throw new ConfigError("RF_STUDIO_SMTP_URL must start with smtp:// or smtps://");
  const webDir = env.RF_STUDIO_WEB_DIR ? resolve(env.RF_STUDIO_WEB_DIR) : undefined;
  let trustedProxies: BlockList | undefined;
  try {
    trustedProxies = parseTrustedProxies(env.RF_STUDIO_TRUSTED_PROXIES);
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
  return {
    publicUrl,
    dataDir,
    host: env.HOST || "0.0.0.0",
    port: integer("PORT", env.PORT, 8080),
    authSecret,
    ...(bootstrapToken === undefined ? {} : { bootstrapToken }),
    ...(webDir === undefined ? {} : { webDir }),
    ...(trustedProxies === undefined ? {} : { trustedProxies }),
    ...(smtpUrl === undefined || from === undefined ? {} : { smtp: { url: smtpUrl, from } }),
    orgStorageQuotaBytes: integer(
      "RF_STUDIO_ORG_STORAGE_QUOTA_BYTES",
      env.RF_STUDIO_ORG_STORAGE_QUOTA_BYTES,
      DEFAULT_ORG_STORAGE_QUOTA_BYTES,
    ),
  };
}
