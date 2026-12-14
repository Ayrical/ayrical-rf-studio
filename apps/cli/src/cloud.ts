import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  apiErrorEnvelopeSchema,
  createProjectRequestSchema,
  meResponseSchema,
  paths,
  projectSummarySchema,
  projectsResponseSchema,
} from "@ayrical-rf/cloud-api";
import {
  CollaborationTransportError,
  REVISION_CONFLICT_TRANSPORT_CODE,
  recoverProjectLedger,
} from "@ayrical-rf/collaboration-core";
import {
  type HostedAuthTokenCapability,
  type HostedAuthTokens,
  HostedOAuthError,
  HttpCollaborationTransport,
  refreshHostedTokens,
  requestWithRetry,
  runHostedDeviceAuthorization,
} from "@ayrical-rf/collaboration-http";
import {
  checksum,
  currentSnapshot,
  currentState,
  type ProjectLedger,
  stateAtRevision,
} from "@ayrical-rf/project-core";
import { z } from "zod";
import { EXIT } from "./output.js";
import { CliError } from "./types.js";

const storedCredentialSchema = z.object({
  origin: z.string().url(),
  clientId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.string().datetime(),
});
const credentialsSchema = z.record(z.string(), storedCredentialSchema);
const cloudConfigSchema = z.strictObject({ default_server: z.string().url() });

export const DEFAULT_CLOUD_REQUEST_TIMEOUT_MS = 30_000;

const authorizationCodes = new Set(["access_denied", "expired_token", "forbidden", "unauthorized"]);

function cloudError(server: string, error: unknown): unknown {
  if (error instanceof CliError) return error;
  if (error instanceof HostedOAuthError) {
    if (error.code === "invalid_response") {
      return new CliError(error.code, error.message, EXIT.network);
    }
    const causeName = error.cause instanceof Error ? error.cause.name : undefined;
    const network =
      (error.status !== undefined && error.status >= 500) ||
      (error.status === undefined &&
        (error.cause instanceof TypeError ||
          causeName === "AbortError" ||
          causeName === "TimeoutError"));
    return new CliError(
      error.code,
      error.message,
      network ? EXIT.network : EXIT.authorization,
      undefined,
      network,
    );
  }
  if (error instanceof CollaborationTransportError) {
    const code = error.code;
    if (code === REVISION_CONFLICT_TRANSPORT_CODE || code === "revision_conflict") {
      return new CliError("revision_conflict", error.message, EXIT.conflict, error.details);
    }
    if (code === "invalid_response") {
      return new CliError(code, error.message, EXIT.network, error.details);
    }
    if (code === "rate_limited") {
      return new CliError(code, error.message, EXIT.network, error.details, true);
    }
    if (code !== undefined && authorizationCodes.has(code)) {
      return new CliError(code, error.message, EXIT.authorization, error.details, false);
    }
    if (code === "http_401" || code === "http_403") {
      return new CliError(
        code === "http_401" ? "unauthorized" : "forbidden",
        error.message,
        EXIT.authorization,
        error.details,
      );
    }
    if (code !== undefined && /^http_5\d\d$/u.test(code)) {
      return new CliError("network_error", error.message, EXIT.network, error.details, true);
    }
    if (code === "network_error") {
      return new CliError("network_error", error.message, EXIT.network, error.details, true);
    }
  }
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) {
    return new CliError(
      "network_error",
      `Cloud request to ${server} timed out`,
      EXIT.network,
      undefined,
      true,
    );
  }
  if (error instanceof TypeError) {
    return new CliError(
      "network_error",
      `Cloud request to ${server} failed: ${error.message}`,
      EXIT.network,
      undefined,
      true,
    );
  }
  if (
    error instanceof Error &&
    /fetch|network|ENOTFOUND|ECONN|socket|timed? ?out/iu.test(error.message)
  ) {
    return new CliError(
      "network_error",
      `Cloud request to ${server} failed: ${error.message}`,
      EXIT.network,
      undefined,
      true,
    );
  }
  return error;
}

async function atCloudBoundary<T>(server: string, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw cloudError(server, error);
  }
}

export function cloudRequestTimeoutMs(seconds?: number): number {
  if (seconds === undefined) return DEFAULT_CLOUD_REQUEST_TIMEOUT_MS;
  const milliseconds = seconds * 1_000;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1 || seconds > 2_147_483) {
    throw new CliError("usage_error", "--timeout is outside the supported range", EXIT.usage);
  }
  return milliseconds;
}

function configDirectory(): string {
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "rfstudio");
}

async function atomicWritePrivateFile(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporaryPath = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(temporaryPath, "wx", 0o600);
    await handle.writeFile(contents);
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, path);
    await chmod(path, 0o600);
  } catch (error) {
    await handle?.close().catch(() => {});
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

export function cloudConfigPath(): string {
  return join(configDirectory(), "cloud.json");
}

async function persistedCloudServer(): Promise<string | undefined> {
  try {
    return cloudConfigSchema.parse(JSON.parse(await readFile(cloudConfigPath(), "utf8")))
      .default_server;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function normalizeCloudServer(value: string, warn = true): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError(
      "usage_error",
      `Invalid Ayrical RF Studio Cloud server URL: ${value}`,
      EXIT.usage,
    );
  }
  const origin = url.origin;
  if (
    warn &&
    url.protocol === "http:" &&
    url.hostname !== "localhost" &&
    url.hostname !== "127.0.0.1"
  )
    process.stderr.write(`Warning: Ayrical RF Studio Cloud server ${origin} uses insecure HTTP.\n`);
  return origin;
}

/**
 * There is no hosted default (ADR 0008): every team runs its own server, so a cloud command
 * with nothing configured fails as a usage error instead of guessing a deployment.
 */
export const NO_CLOUD_SERVER_MESSAGE =
  "No Ayrical RF Studio server configured. Pass --server https://studio.example.com, set RF_STUDIO_CLOUD_URL, or run `rf-studio login --server <url> --set-default`.";

/** Resolves --server, then RF_STUDIO_CLOUD_URL, then the persisted default; undefined when none. */
export async function configuredCloudServer(explicit?: string): Promise<string | undefined> {
  if (explicit) return normalizeCloudServer(explicit);
  const environment = process.env.RF_STUDIO_CLOUD_URL;
  if (environment) return normalizeCloudServer(environment);
  const saved = await persistedCloudServer();
  return saved ? normalizeCloudServer(saved) : undefined;
}

/** The server a cloud command talks to; a usage error when none is configured. */
export async function cloudServer(explicit?: string): Promise<string> {
  const server = await configuredCloudServer(explicit);
  if (server === undefined)
    throw new CliError("server_not_configured", NO_CLOUD_SERVER_MESSAGE, EXIT.usage);
  return server;
}

export async function storeDefaultCloudServer(server: string): Promise<void> {
  const path = cloudConfigPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(
    path,
    `${JSON.stringify({ default_server: normalizeCloudServer(server, false) }, null, 2)}\n`,
    { mode: 0o600 },
  );
  await chmod(path, 0o600);
}

export function credentialsPath(): string {
  return join(configDirectory(), "credentials.json");
}

/**
 * Remove every stored credential (`rf-studio logout` with no server configured), including tokens
 * for servers that are no longer configured.
 * Returns the servers that had credentials. An unreadable file is removed too.
 */
export async function clearAllCloudCredentials(path = credentialsPath()): Promise<string[]> {
  let servers: string[] = [];
  try {
    const text = await readFile(path, "utf8");
    try {
      servers = Object.keys(credentialsSchema.parse(JSON.parse(text))).sort();
    } catch {
      servers = [];
    }
    await unlink(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  return servers;
}

function credentialPermissionsSafe(mode: number): boolean {
  return process.platform === "win32" || (mode & 0o077) === 0;
}

export interface CloudCredentialStatus {
  credential_file: string;
  credential_file_permissions_safe: boolean | null;
  credentials_exist: boolean;
  expires_at: string | null;
  expired: boolean | null;
}

export async function cloudCredentialStatus(
  server?: string,
  now: () => number = Date.now,
): Promise<CloudCredentialStatus> {
  const path = credentialsPath();
  let permissionsSafe: boolean;
  try {
    permissionsSafe = credentialPermissionsSafe((await stat(path)).mode);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return {
        credential_file: path,
        credential_file_permissions_safe: null,
        credentials_exist: false,
        expires_at: null,
        expired: null,
      };
    }
    throw error;
  }
  const credentials = credentialsSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const credential = server === undefined ? undefined : credentials[server];
  const expiresAt = credential && credential.origin === server ? credential.expiresAt : null;
  return {
    credential_file: path,
    credential_file_permissions_safe: permissionsSafe,
    credentials_exist: expiresAt !== null,
    expires_at: expiresAt,
    expired: expiresAt === null ? null : Date.parse(expiresAt) <= now(),
  };
}

export class FileHostedAuthTokenCapability implements HostedAuthTokenCapability {
  readonly #path: string;
  readonly #server: string;
  readonly #fetch: typeof globalThis.fetch;
  readonly #requestTimeoutMs: number;
  #refreshInFlight: Promise<HostedAuthTokens> | undefined;
  constructor(
    server: string,
    options: {
      path?: string;
      fetch?: typeof globalThis.fetch;
      requestTimeoutMs?: number;
    } = {},
  ) {
    this.#server = server;
    this.#path = options.path ?? credentialsPath();
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_CLOUD_REQUEST_TIMEOUT_MS;
  }
  async store(tokens: HostedAuthTokens): Promise<void> {
    let credentials: z.infer<typeof credentialsSchema>;
    try {
      credentials = await this.#loadAll();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      credentials = {};
    }
    credentials[this.#server] = { origin: this.#server, ...tokens };
    await atomicWritePrivateFile(this.#path, `${JSON.stringify(credentials, null, 2)}\n`);
  }
  async #assertSafe(): Promise<void> {
    const metadata = await stat(this.#path);
    if (!credentialPermissionsSafe(metadata.mode))
      throw new Error(`Credential file ${this.#path} must have permissions 0600`);
  }
  async load(): Promise<HostedAuthTokens | null> {
    try {
      const credential = (await this.#loadAll())[this.#server];
      if (!credential || credential.origin !== this.#server) return null;
      const { accessToken, refreshToken, expiresAt, clientId } = credential;
      return { accessToken, refreshToken, expiresAt, clientId };
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }
  async clear(): Promise<void> {
    await this.clearWithStatus();
  }
  async clearWithStatus(): Promise<boolean> {
    try {
      const parsed = credentialsSchema.parse(JSON.parse(await readFile(this.#path, "utf8")));
      const hadCredentials = Object.hasOwn(parsed, this.#server);
      delete parsed[this.#server];
      if (Object.keys(parsed).length === 0) await unlink(this.#path);
      else {
        await atomicWritePrivateFile(this.#path, `${JSON.stringify(parsed, null, 2)}\n`);
      }
      return hadCredentials;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    }
  }
  async #loadAll() {
    await this.#assertSafe();
    return credentialsSchema.parse(JSON.parse(await readFile(this.#path, "utf8")));
  }
  async refresh(tokens: HostedAuthTokens): Promise<HostedAuthTokens> {
    if (this.#refreshInFlight) return this.#refreshInFlight;
    this.#refreshInFlight = this.#refresh(tokens).finally(() => {
      this.#refreshInFlight = undefined;
    });
    return this.#refreshInFlight;
  }
  async #refresh(tokens: HostedAuthTokens): Promise<HostedAuthTokens> {
    const stored = await this.load();
    if (!stored || stored.clientId !== tokens.clientId)
      throw new HostedOAuthError("refresh_failed", `No credentials issued by ${this.#server}`);
    if (stored.refreshToken !== tokens.refreshToken) return stored;
    return refreshHostedTokens(this.#server, tokens, {
      fetch: this.#fetch,
      requestTimeoutMs: this.#requestTimeoutMs,
    });
  }
}

function parseCloudResponse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new CliError(
      "invalid_response",
      "Cloud response failed schema validation",
      EXIT.network,
      parsed.error.issues,
    );
  }
  return parsed.data;
}

export interface CloudRequestDependencies {
  fetch?: typeof globalThis.fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}

async function jsonRequest(
  server: string,
  auth: HostedAuthTokenCapability,
  path: string,
  init: RequestInit = {},
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
  dependencies: CloudRequestDependencies = {},
): Promise<unknown> {
  return atCloudBoundary(server, async () => {
    let tokens = await auth.load();
    if (!tokens)
      throw new CliError("unauthorized", "Run 'rf-studio login' first", EXIT.authorization);
    const fetchImpl = dependencies.fetch ?? fetch;
    const method = (init.method ?? "GET").toUpperCase();
    const retryBudget = { remaining: 2 };
    const send = (token: string) =>
      requestWithRetry(
        () =>
          fetchImpl(`${server}${path}`, {
            ...init,
            signal: AbortSignal.timeout(requestTimeoutMs),
            headers: {
              ...(init.body === undefined ? {} : { "content-type": "application/json" }),
              ...init.headers,
              authorization: `Bearer ${token}`,
            },
          }),
        {
          // jsonRequest's only mutation is project creation. It has no
          // idempotency key, so POST remains single-attempt.
          enabled: method === "GET",
          requestTimeoutMs,
          ...(dependencies.sleep === undefined ? {} : { sleep: dependencies.sleep }),
          ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
          budget: retryBudget,
        },
      );
    let response = await send(tokens.accessToken);
    if (response.status === 401) {
      tokens = await auth.refresh(tokens);
      await auth.store(tokens);
      response = await send(tokens.accessToken);
    }
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      if (!response.ok) {
        const authorization = response.status === 401 || response.status === 403;
        throw new CliError(
          authorization
            ? response.status === 401
              ? "unauthorized"
              : "forbidden"
            : "network_error",
          `Cloud request failed with status ${response.status}`,
          authorization ? EXIT.authorization : EXIT.network,
          undefined,
          response.status >= 500,
        );
      }
      throw new CliError("invalid_response", "Cloud response was not valid JSON", EXIT.network);
    }
    if (!response.ok) {
      const parsed = apiErrorEnvelopeSchema.safeParse(value);
      if (!parsed.success) {
        throw new CliError(
          "network_error",
          `Cloud request failed with status ${response.status}`,
          EXIT.network,
          undefined,
          response.status >= 500,
        );
      }
      const apiError = parsed.data.error;
      const network = response.status >= 500 || apiError.code === "rate_limited";
      const exit = network
        ? EXIT.network
        : authorizationCodes.has(apiError.code) || apiError.code === "quota_exceeded"
          ? EXIT.authorization
          : apiError.code === "not_found"
            ? EXIT.notFound
            : ["revision_conflict", "idempotency_conflict", "conflict"].includes(apiError.code)
              ? EXIT.conflict
              : ["validation_failed", "unsupported_schema_version", "payload_too_large"].includes(
                    apiError.code,
                  )
                ? EXIT.validation
                : EXIT.internal;
      throw new CliError(apiError.code, apiError.message, exit, apiError.details, network);
    }
    return value;
  });
}

export async function deviceLogin(
  server: string,
  auth: HostedAuthTokenCapability,
  announce: (value: { verificationUri: string; userCode: string }) => void,
  fetchImpl: typeof globalThis.fetch = fetch,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
): Promise<HostedAuthTokens> {
  return atCloudBoundary(server, () =>
    runHostedDeviceAuthorization(server, auth, announce, {
      clientName: "Ayrical RF Studio CLI",
      fetch: fetchImpl,
      requestTimeoutMs,
    }),
  );
}

export async function listCloudProjects(
  server: string,
  auth: HostedAuthTokenCapability,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
  dependencies: CloudRequestDependencies = {},
) {
  const me = parseCloudResponse(
    meResponseSchema,
    await jsonRequest(server, auth, paths.me, {}, requestTimeoutMs, dependencies),
  );
  const listings = await Promise.all(
    me.organizations.map(async (organization) => {
      try {
        const projects = parseCloudResponse(
          projectsResponseSchema,
          await jsonRequest(
            server,
            auth,
            paths.organizationProjects(organization.id),
            {},
            requestTimeoutMs,
            dependencies,
          ),
        ).projects;
        return { organization, projects };
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        return {
          organization,
          warning: {
            code: error.code,
            message: error.message,
            retryable: error.retryable,
            organization: {
              id: organization.id,
              name: organization.name,
              slug: organization.slug,
            },
          },
        };
      }
    }),
  );
  return {
    projects: listings.flatMap((listing) =>
      "projects" in listing
        ? listing.projects.map((project) => ({
            organization: {
              id: listing.organization.id,
              name: listing.organization.name,
              slug: listing.organization.slug,
            },
            ...project,
          }))
        : [],
    ),
    warnings: listings.flatMap((listing) => ("warning" in listing ? [listing.warning] : [])),
  };
}

export async function cloudWhoAmI(
  server: string,
  auth: HostedAuthTokenCapability,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
  now: () => number = Date.now,
) {
  const stored = await auth.load();
  if (!stored)
    throw new CliError("unauthorized", "Run 'rf-studio login' first", EXIT.authorization, {
      server,
      token: { credentials_exist: false, expires_at: null, expired: null },
    });
  const me = meResponseSchema.parse(
    await jsonRequest(server, auth, paths.me, {}, requestTimeoutMs),
  );
  return {
    user: me.user,
    organizations: me.organizations.map(({ id, name, slug, role }) => ({ id, name, slug, role })),
    server,
    token: {
      credentials_exist: true,
      expires_at: stored.expiresAt,
      expired: Date.parse(stored.expiresAt) <= now(),
    },
  };
}

export async function createCloudProject(
  server: string,
  auth: HostedAuthTokenCapability,
  ledger: ProjectLedger,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
  organizationSelector?: string,
) {
  const me = parseCloudResponse(
    meResponseSchema,
    await jsonRequest(server, auth, paths.me, {}, requestTimeoutMs),
  );
  const available = me.organizations
    .map(({ id, name, slug }) => `${name} (${slug}; ${id})`)
    .join(", ");
  let organization = me.organizations[0];
  if (organizationSelector === undefined) {
    if (me.organizations.length !== 1)
      throw new CliError(
        "usage_error",
        `Cloud project creation requires an account with exactly one organization; this account has ${me.organizations.length}. Use --org <id-or-slug> to select one${available ? ` from: ${available}` : ""}`,
        EXIT.usage,
      );
  } else {
    const matches = me.organizations.filter(
      ({ id, slug }) => id === organizationSelector || slug === organizationSelector,
    );
    if (matches.length !== 1)
      throw new CliError(
        "usage_error",
        `${matches.length === 0 ? "Unknown" : "Ambiguous"} organization '${organizationSelector}'. Available organizations: ${available || "none"}`,
        EXIT.usage,
      );
    organization = matches[0];
  }
  if (!organization)
    throw new CliError(
      "usage_error",
      "Cloud project creation requires an organization",
      EXIT.usage,
    );
  const state = currentState(ledger);
  const body = createProjectRequestSchema.parse({
    localProjectId: state.project.id,
    name: state.project.name,
    ...(state.project.description === undefined ? {} : { description: state.project.description }),
    ledger,
  });
  try {
    return parseCloudResponse(
      projectSummarySchema,
      await jsonRequest(
        server,
        auth,
        paths.organizationProjects(organization.id),
        {
          method: "POST",
          body: JSON.stringify(body),
        },
        requestTimeoutMs,
      ),
    );
  } catch (error) {
    if (error instanceof CliError && error.code === "conflict")
      throw new CliError(
        "conflict",
        `A cloud project with this local project id already exists in ${organization.name} (${organization.slug}); use 'rf-studio cloud bind' or pull it first`,
        EXIT.conflict,
        error.details,
      );
    throw error;
  }
}

const bindingsPath = () =>
  join(
    process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
    "rfstudio",
    "cloud-bindings.json",
  );

const projectBindingsSchema = z.record(z.string(), z.string());
const originBindingsSchema = z.record(z.string(), projectBindingsSchema);
type OriginBindings = z.infer<typeof originBindingsSchema>;

async function loadBindings(server: string): Promise<{
  all: OriginBindings;
  current: Record<string, string>;
  legacy: boolean;
}> {
  try {
    const value: unknown = JSON.parse(await readFile(bindingsPath(), "utf8"));
    const legacy = projectBindingsSchema.safeParse(value);
    if (legacy.success) {
      // The legacy flat shape has no server metadata. Reads expose it only to the current
      // origin, and the next write moves it under that origin instead of guessing provenance.
      return { all: {}, current: legacy.data, legacy: true };
    }
    const all = originBindingsSchema.parse(value);
    const current = Object.hasOwn(all, server) ? all[server] : undefined;
    return { all, current: current ?? {}, legacy: false };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { all: {}, current: {}, legacy: false };
    throw error;
  }
}

async function storeBinding(
  server: string,
  localProjectId: string,
  remoteProjectId: string,
): Promise<void> {
  const loaded = await loadBindings(server);
  const current = { ...loaded.current, [localProjectId]: remoteProjectId };
  const bindings = loaded.legacy ? { [server]: current } : { ...loaded.all, [server]: current };
  const path = bindingsPath();
  await atomicWritePrivateFile(path, `${JSON.stringify(bindings, null, 2)}\n`);
}

export async function pushCloudProject(
  server: string,
  auth: HostedAuthTokenCapability,
  ledger: ProjectLedger,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
  organizationSelector?: string,
) {
  return atCloudBoundary(server, async () => {
    const localProjectId = currentState(ledger).project.id;
    const bindings = (await loadBindings(server)).current;
    const remoteProjectId = Object.hasOwn(bindings, localProjectId)
      ? bindings[localProjectId]
      : undefined;
    if (!remoteProjectId) {
      const project = await createCloudProject(
        server,
        auth,
        ledger,
        requestTimeoutMs,
        organizationSelector,
      );
      await storeBinding(server, localProjectId, project.id);
      return { project, created: true, pushed: 0 };
    }
    const transport = new HttpCollaborationTransport(server, auth, {
      clientName: "Ayrical RF Studio CLI",
      platform: process.platform,
      requestTimeoutMs,
    });
    const head = await transport.loadProjectHead(remoteProjectId);
    if (head.revision > currentSnapshot(ledger).revision)
      throw new CliError(
        "revision_conflict",
        "Cloud project is ahead of the local portable project",
        EXIT.conflict,
      );
    if (checksum(stateAtRevision(ledger, head.revision)) !== head.snapshotChecksum)
      throw new CliError(
        "revision_conflict",
        "Cloud and local project histories diverged; pull the cloud project before pushing",
        EXIT.conflict,
      );
    let pushed = 0;
    for (const transaction of ledger.transactions.filter(
      ({ committedRevision }) => committedRevision > head.revision,
    )) {
      const resultingState = stateAtRevision(ledger, transaction.committedRevision);
      await transport.push(remoteProjectId, {
        originalTransactionId: transaction.id,
        transactionId: transaction.id,
        baseRevision: transaction.baseRevision,
        commands: [],
        transaction,
        resultingState,
        snapshotChecksum: checksum(resultingState),
      });
      pushed += 1;
    }
    return { projectId: remoteProjectId, created: false, pushed };
  });
}

export async function pullCloudProject(
  server: string,
  auth: HostedAuthTokenCapability,
  projectId: string,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
): Promise<ProjectLedger> {
  return atCloudBoundary(server, async () => {
    const ledger = await recoverProjectLedger(
      new HttpCollaborationTransport(server, auth, { requestTimeoutMs }),
      projectId,
    );
    await storeBinding(server, currentState(ledger).project.id, projectId);
    return ledger;
  });
}

export async function bindCloudProject(
  server: string,
  auth: HostedAuthTokenCapability,
  ledger: ProjectLedger,
  projectId: string,
  requestTimeoutMs = DEFAULT_CLOUD_REQUEST_TIMEOUT_MS,
) {
  return atCloudBoundary(server, async () => {
    const project = parseCloudResponse(
      projectSummarySchema,
      await jsonRequest(server, auth, paths.project(projectId), {}, requestTimeoutMs),
    );
    const localProjectId = currentState(ledger).project.id;
    if (project.localProjectId !== localProjectId)
      throw new CliError(
        "usage_error",
        `Local project id '${localProjectId}' does not match cloud project local id '${project.localProjectId}'`,
        EXIT.usage,
      );
    await storeBinding(server, localProjectId, project.id);
    return { project_id: project.id, local_project_id: localProjectId };
  });
}

export const cloudClientId = () => `cli:${randomUUID()}`;
