import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { link, lstat, open, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  currentSnapshot,
  exportProjectJson,
  HistoryConflictError,
  importProjectJson,
  type ProjectLedger,
} from "@ayrical-rf/project-core";
import { readAtMost, readBounded } from "./bounded-read.js";
import { abortableDelay, throwIfRequestAborted } from "./request-context.js";
import { McpServiceError } from "./service-errors.js";

export const MAX_PROJECT_BYTES = 50 * 1024 * 1024;
/** Lock and reclaim records this repository writes are ~150 bytes; anything larger is not ours. */
export const MAX_LOCK_METADATA_BYTES = 4_096;
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
export const DEFAULT_STALE_LOCK_MS = 120_000;
export const RECLAIM_CLAIM_MS = 10_000;

// Windows also uses permission errnos for pending-delete or antivirus-held files; those
// require observed lock context before they can be treated as contention.
const LOCK_CONTENTION_ERROR_CODES = new Set(["EBUSY", "ENOTSUP", "EXDEV"]);

type ProjectMetadataReader = (path: string) => Promise<Stats>;
type LockIdentity = string | { size: 0; mtimeMs: number };
type ContendedLock = {
  metadata: Record<string, unknown> | undefined;
  createdAtMs: number;
  expiresAt: number;
  identity: LockIdentity | undefined;
};

export interface FileRepositoryOptions {
  lockTimeoutMs?: number;
  /** Lease duration after which a crashed writer's lock may be reclaimed. */
  staleLockMs?: number;
  retryDelayMs?: number;
  /** Injectable durability confirmation used by platform adapters and failure-path tests. */
  syncDirectory?: (directoryPath: string) => Promise<void>;
  /** Injectable project-read dependencies for platform-specific failure-path tests. */
  platform?: NodeJS.Platform;
  readProjectMetadata?: ProjectMetadataReader;
  openProject?: typeof open;
  /** Injectable reclaim-claim boundary used by concurrency and failure-path tests. */
  reclaimClaimed?: () => Promise<void>;
  /** Injectable boundary immediately before the final destination validation. */
  beforeCommitValidation?: () => Promise<void>;
  /**
   * Byte bound applied to every read and write of the project file.
   *
   * Defaults to {@link MAX_PROJECT_BYTES}. Lowering it is how growth-past-the-limit is exercised
   * without materialising a 50 MiB fixture; production callers leave it unset.
   */
  maxProjectBytes?: number;
}

export interface ProjectRepository {
  load(): Promise<ProjectLedger>;
  loadForUpdate?(): Promise<ProjectRepositoryLoad>;
  save(
    ledger: ProjectLedger,
    expectedRevision: number,
    expectedContentSha256?: string,
    signal?: AbortSignal,
  ): Promise<void>;
  readonly description: string;
}

export interface ProjectRepositoryLoad {
  ledger: ProjectLedger;
  /** Exact digest of the bytes loaded from durable storage, when the repository supports it. */
  contentSha256?: string;
}

/**
 * Parsed-project cache entry for {@link FileProjectRepository}.
 *
 * The probe is the identity and freshness of the exact opened file descriptor: device, inode, byte
 * size, and nanosecond modification time. An atomic-rename write (the only write path) always yields
 * a new inode, and any editor changes size or mtime, so the probe invalidates on every real edit and
 * external edits always win. The mtime is compared at nanosecond precision (`stat({ bigint: true })`
 * `mtimeNs`): two separate write cycles cannot land on an identical nanosecond, so even a same-size
 * in-place rewrite invalidates the cache. The only way to defeat the probe is to deliberately
 * restore a byte-identical size *and* the exact prior nanosecond timestamp, which is outside the MCP
 * local-file trust model — the connection trusts its explicit project file, matching the existing
 * cooperative-lock model.
 */
interface ParsedProjectCacheEntry {
  readonly device: bigint;
  readonly inode: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly contentSha256: string;
  readonly ledger: ProjectLedger;
}

export class InMemoryProjectRepository implements ProjectRepository {
  readonly description = "in-memory project";
  #ledger: ProjectLedger;

  constructor(ledger: ProjectLedger) {
    this.#ledger = importProjectJson(exportProjectJson(ledger));
  }

  async load(): Promise<ProjectLedger> {
    return importProjectJson(exportProjectJson(this.#ledger));
  }

  async save(
    ledger: ProjectLedger,
    expectedRevision: number,
    _expectedContentSha256?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfRequestAborted(signal);
    const actualRevision = currentSnapshot(this.#ledger).revision;
    if (actualRevision !== expectedRevision) {
      throw new HistoryConflictError(
        `Expected repository revision ${expectedRevision}, but current revision is ${actualRevision}`,
        "revision",
      );
    }
    this.#ledger = importProjectJson(exportProjectJson(ledger));
  }
}

/** A repository scoped to exactly one portable project JSON file. */
export class FileProjectRepository implements ProjectRepository {
  readonly path: string;
  readonly description: string;
  readonly #lockPath: string;
  readonly #lockTimeoutMs: number;
  readonly #staleLockMs: number;
  readonly #retryDelayMs: number;
  readonly #syncDirectory: (directoryPath: string) => Promise<void>;
  readonly #platform: NodeJS.Platform;
  readonly #readProjectMetadata: ProjectMetadataReader;
  readonly #openProject: typeof open;
  readonly #reclaimClaimed: () => Promise<void>;
  readonly #beforeCommitValidation: () => Promise<void>;
  readonly #maxProjectBytes: number;
  /**
   * In-process parse cache. Read paths reuse it on a fresh-descriptor probe hit; the write path
   * never reads it (it re-reads and re-verifies the bytes under the exclusive lock) and clears it
   * after a committed replacement so the next read re-parses the newly written file.
   */
  #cache: ParsedProjectCacheEntry | undefined;

  constructor(projectFile: string, options: FileRepositoryOptions = {}) {
    if (!projectFile.trim())
      throw new McpServiceError("validation_failed", "A project file path is required");
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(projectFile)) {
      throw new McpServiceError(
        "validation_failed",
        "Project file must be a local path, not a URL",
      );
    }
    this.path = resolve(projectFile);
    this.description = this.path;
    this.#lockPath = `${this.path}.lock`;
    this.#lockTimeoutMs = boundedDuration(
      options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
      "lockTimeoutMs",
      60_000,
    );
    this.#staleLockMs = boundedDuration(
      options.staleLockMs ?? DEFAULT_STALE_LOCK_MS,
      "staleLockMs",
      10 * 60_000,
    );
    this.#retryDelayMs = boundedDuration(options.retryDelayMs ?? 25, "retryDelayMs", 1_000);
    this.#syncDirectory = options.syncDirectory ?? syncDirectory;
    this.#platform = options.platform ?? process.platform;
    this.#readProjectMetadata = options.readProjectMetadata ?? lstat;
    this.#openProject = options.openProject ?? open;
    this.#reclaimClaimed = options.reclaimClaimed ?? (() => Promise.resolve());
    this.#beforeCommitValidation = options.beforeCommitValidation ?? (() => Promise.resolve());
    this.#maxProjectBytes = boundedProjectBytes(options.maxProjectBytes ?? MAX_PROJECT_BYTES);
  }

  async load(): Promise<ProjectLedger> {
    return (await this.#readRegularProject(true)).ledger;
  }

  /**
   * Create a new genesis project without ever replacing an existing path.
   *
   * The fully synced temporary file is promoted with an exclusive hard link so a concurrent
   * creator, file, or symlink wins safely instead of being overwritten on POSIX or Windows.
   */
  async create(ledger: ProjectLedger): Promise<void> {
    const snapshot = currentSnapshot(ledger);
    if (snapshot.revision !== 0 || ledger.transactions.length !== 0) {
      throw new TypeError(
        "A new project file must contain only its revision-zero genesis snapshot",
      );
    }
    const serialized = exportProjectJson(ledger, true);
    if (Buffer.byteLength(serialized, "utf8") > this.#maxProjectBytes) {
      throw new RangeError(`Project file exceeds the ${this.#maxProjectBytes} byte limit`);
    }
    await this.#withExclusiveLock(async () => {
      const temporaryPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(temporaryPath, "wx", 0o600);
        await handle.writeFile(serialized, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        try {
          await link(temporaryPath, this.path);
        } catch (error) {
          if (isErrorCode(error, "EEXIST")) {
            throw new HistoryConflictError(
              "Project destination already exists; refusing to overwrite it",
              "dependency",
            );
          }
          throw error;
        }
        if (process.platform !== "win32") {
          const directory = await open(dirname(this.path), "r").catch(() => undefined);
          if (directory) {
            try {
              await directory.sync();
            } finally {
              await directory.close();
            }
          }
        }
      } finally {
        await handle?.close().catch(() => undefined);
        await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
    });
  }

  async loadForUpdate(): Promise<ProjectRepositoryLoad> {
    const current = await this.#readRegularProject(true);
    return { ledger: current.ledger, contentSha256: current.contentSha256 };
  }

  async save(
    ledger: ProjectLedger,
    expectedRevision: number,
    expectedContentSha256?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    throwIfRequestAborted(signal);
    if (!/^[0-9a-f]{64}$/u.test(expectedContentSha256 ?? "")) {
      throw new HistoryConflictError(
        "File repository writes require the exact SHA-256 returned by loadForUpdate",
        "dependency",
      );
    }
    await this.#withExclusiveLock(async () => {
      throwIfRequestAborted(signal);
      // The write path never trusts the parse cache: it re-reads the real bytes under the lock so
      // the content-hash and revision guards below defend against any concurrent or external edit.
      const current = await this.#readRegularProject(false);
      throwIfRequestAborted(signal);
      if (current.contentSha256 !== expectedContentSha256) {
        throw new HistoryConflictError(
          "Project file content changed after it was loaded; refusing a stale replacement",
          "revision",
        );
      }
      const actualRevision = currentSnapshot(current.ledger).revision;
      if (actualRevision !== expectedRevision) {
        throw new HistoryConflictError(
          `Expected repository revision ${expectedRevision}, but current revision is ${actualRevision}`,
          "revision",
        );
      }
      const nextRevision = currentSnapshot(ledger).revision;
      if (nextRevision !== expectedRevision + 1)
        throw new HistoryConflictError(
          `Saved ledger revision must be ${expectedRevision + 1}, not ${nextRevision}`,
          "revision",
        );

      const serialized = exportProjectJson(ledger, true);
      if (Buffer.byteLength(serialized, "utf8") > this.#maxProjectBytes)
        throw new McpServiceError(
          "validation_failed",
          `Project file exceeds the ${this.#maxProjectBytes} byte limit`,
        );
      const temporaryPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      let replaced = false;
      try {
        throwIfRequestAborted(signal);
        handle = await open(temporaryPath, "wx", 0o600);
        await handle.writeFile(serialized, "utf8");
        await handle.sync();
        await handle.close();
        handle = undefined;
        await this.#beforeCommitValidation();
        await this.#assertDestinationUnchanged(current.contentSha256);
        throwIfRequestAborted(signal);
        // Node has no portable compare-and-swap rename on macOS, Linux, and Windows: hard links
        // cannot replace an existing name, and an open handle does not portably prevent another
        // process from replacing that name. The descriptor re-read plus post-read fstat/lstat
        // therefore shrink, but cannot close, the residual window. Ordinary edits are detected
        // through the last lstat; a deliberately metadata-preserving in-place rewrite could evade
        // detection after the read, and any replacement after that lstat can precede this rename.
        // Repository-aware writers remain excluded by the adjacent lock throughout.
        await rename(temporaryPath, this.path);
        replaced = true;
        // The durable file now has a new inode; drop the stale parse so the next read re-parses it.
        this.#cache = undefined;
        await this.#syncDirectory(dirname(this.path));
      } catch (error) {
        if (replaced) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new McpServiceError(
            "commit_outcome_unknown",
            `Project replacement completed but durability confirmation failed (${detail}); retry the identical request with the same idempotency_key to resolve the outcome`,
          );
        }
        throw error;
      } finally {
        await handle?.close().catch(() => undefined);
        await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
    }, signal);
  }

  async #assertDestinationUnchanged(expectedContentSha256: string): Promise<void> {
    const conflict = () =>
      new HistoryConflictError(
        "Project file changed outside the repository lock; refusing replacement",
        "revision",
      );
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      ({ handle } = await this.#openRegularProject());
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size > BigInt(this.#maxProjectBytes)) throw conflict();
      const bytes = await readBounded(handle, this.#maxProjectBytes, "Project file");
      const after = await handle.stat({ bigint: true });
      const target = await lstat(this.path, { bigint: true });
      if (
        !after.isFile() ||
        !target.isFile() ||
        target.isSymbolicLink() ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs ||
        after.dev !== target.dev ||
        after.ino !== target.ino ||
        after.size !== target.size ||
        after.mtimeNs !== target.mtimeNs ||
        createHash("sha256").update(bytes).digest("hex") !== expectedContentSha256
      ) {
        throw conflict();
      }
    } catch (error) {
      if (error instanceof HistoryConflictError) throw error;
      if (
        isErrorCode(error, "ENOENT") ||
        (error instanceof McpServiceError && error.code === "validation_failed")
      ) {
        throw conflict();
      }
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async #readRegularProject(useCache: boolean): Promise<{
    ledger: ProjectLedger;
    contentSha256: string;
  }> {
    const { handle } = await this.#openRegularProject();
    try {
      // BigInt stats give a nanosecond mtime; a millisecond mtime would let a same-size in-place
      // rewrite inside one millisecond pass the freshness probe and serve a stale parse.
      const metadata = await handle.stat({ bigint: true });
      if (!metadata.isFile()) throw new Error("The configured project path is not a regular file");
      if (metadata.size > BigInt(this.#maxProjectBytes))
        throw new McpServiceError(
          "validation_failed",
          `Project file exceeds the ${this.#maxProjectBytes} byte limit`,
        );
      // Probe the exact opened descriptor. On a hit the file is byte-identical to the parse we
      // already hold (device, inode, byte size, and nanosecond mtime all match), so the bounded
      // read, UTF-8 decode, ledger validation, and SHA-256 are all skipped. The revision and
      // content hash we return therefore stay truthful for the file on disk.
      const cached = this.#cache;
      if (
        useCache &&
        cached !== undefined &&
        cached.device === metadata.dev &&
        cached.inode === metadata.ino &&
        cached.size === metadata.size &&
        cached.mtimeNs === metadata.mtimeNs
      ) {
        return {
          ledger: cached.ledger,
          contentSha256: cached.contentSha256,
        };
      }
      // The stat above is advisory only: the file may grow before or during the read, so the
      // handle read is what actually bounds the allocation.
      const bytes = await readBounded(handle, this.#maxProjectBytes, "Project file");
      let content: string;
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        // Input corruption, like invalid JSON below — not an internal failure.
        throw new McpServiceError("validation_failed", "Project file is not valid UTF-8 text");
      }
      let ledger: ProjectLedger;
      try {
        ledger = importProjectJson(content, { maxBytes: this.#maxProjectBytes });
      } catch (error) {
        throw new McpServiceError(
          "validation_failed",
          error instanceof Error ? error.message : "Portable project is invalid",
        );
      }
      const contentSha256 = createHash("sha256").update(bytes).digest("hex");
      if (useCache) {
        this.#cache = {
          device: metadata.dev,
          inode: metadata.ino,
          size: metadata.size,
          mtimeNs: metadata.mtimeNs,
          contentSha256,
          ledger,
        };
      }
      return {
        ledger,
        contentSha256,
      };
    } finally {
      await handle.close();
    }
  }

  async #openRegularProject() {
    const attempts = this.#platform === "win32" ? 4 : 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const pathMetadata = await this.#readProjectMetadata(this.path);
        if (!pathMetadata.isFile() || pathMetadata.isSymbolicLink())
          throw new McpServiceError(
            "validation_failed",
            "The configured project path must be a non-symlink regular file",
          );
        const noFollow = constants.O_NOFOLLOW ?? 0;
        const handle = await this.#openProject(this.path, constants.O_RDONLY | noFollow);
        return { pathMetadata, handle };
      } catch (error) {
        if (!isErrorCode(error, "ENOENT") || attempt >= attempts) throw error;
        await abortableDelay(this.#retryDelayMs);
      }
    }
  }

  async #withExclusiveLock<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    throwIfRequestAborted(signal);
    const token = randomUUID();
    const deadline = Date.now() + this.#lockTimeoutMs;
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let observedLock = false;
    while (!handle) {
      throwIfRequestAborted(signal);
      try {
        handle = await open(this.#lockPath, "wx", 0o600);
        await handle.writeFile(
          JSON.stringify({
            token,
            pid: process.pid,
            createdAt: new Date().toISOString(),
            expiresAt: Date.now() + this.#staleLockMs,
          }),
          "utf8",
        );
        await handle.sync();
      } catch (error) {
        const openedOwnLock = handle !== undefined;
        await handle?.close().catch(() => undefined);
        handle = undefined;
        if (!isErrorCode(error, "EEXIST")) {
          if (
            !openedOwnLock &&
            !observedLock &&
            this.#platform === "win32" &&
            (isErrorCode(error, "EACCES") || isErrorCode(error, "EPERM"))
          ) {
            // A first wx denial can be an in-use file on Windows. Absence (or an
            // inaccessible parent) supplies no such evidence and must fail as I/O.
            const metadata = await lstat(this.#lockPath).catch(() => undefined);
            observedLock = metadata?.isFile() === true && !metadata.isSymbolicLink();
          }
          if (
            isLockContentionError(
              error,
              this.#platform === "win32" && observedLock && !openedOwnLock,
            )
          )
            throw new HistoryConflictError(this.#lockContentionMessage(undefined), "lock");
          throw error;
        }
        // Retain this through reclamation: unlink may leave a still-open Windows lock
        // pending deletion, so the next wx fails with EPERM rather than EEXIST.
        observedLock = true;
        await this.#assertContendedLockPathIsSafe();
        const lock = await this.#contendedLock();
        if (lock?.expiresAt !== undefined && lock.expiresAt <= Date.now()) {
          const reclaimPath = `${this.#lockPath}.reclaim`;
          const reclaimerToken = randomUUID();
          let claimHandle: Awaited<ReturnType<typeof open>> | undefined;
          try {
            claimHandle = await open(reclaimPath, "wx", 0o600);
            await claimHandle.writeFile(
              JSON.stringify({
                reclaimerToken,
                staleLockToken: lock.identity,
                claimedAt: new Date().toISOString(),
              }),
              "utf8",
            );
            await claimHandle.sync();
            await claimHandle.close();
            claimHandle = undefined;
            await this.#reclaimClaimed();
          } catch (claimError) {
            await claimHandle?.close().catch(() => undefined);
            if (isErrorCode(claimError, "EEXIST")) {
              try {
                const claim = await lstat(reclaimPath);
                if (claim.mtimeMs + RECLAIM_CLAIM_MS <= Date.now())
                  await rm(reclaimPath, { force: true });
              } catch (markerError) {
                if (!isErrorCode(markerError, "ENOENT")) {
                  if (isLockContentionError(markerError, this.#platform === "win32"))
                    throw new HistoryConflictError(this.#lockContentionMessage(lock), "lock");
                  throw markerError;
                }
              }
              await this.#waitForLock(lock, deadline, signal);
              continue;
            }
            if (isErrorCode(claimError, "ENOENT")) {
              await this.#waitForLock(lock, deadline, signal);
              continue;
            }
            if (isLockContentionError(claimError, this.#platform === "win32"))
              throw new HistoryConflictError(this.#lockContentionMessage(lock), "lock");
            throw claimError;
          }
          try {
            const current = await this.#contendedLock();
            if (current && lockIdentitiesEqual(current.identity, lock.identity)) {
              // The fresh EEXCL marker closes the verify/remove TOCTOU: while it is valid,
              // the stale lock keeps normal open("wx") contenders out and marker ownership
              // keeps other reclaimers from removing it. A crashed holder either removed the
              // stale lock (so wx succeeds and the orphan marker expires) or did not, in which
              // case reclamation retries after the short marker lease.
              await rm(this.#lockPath);
              const age = Math.max(0, Date.now() - lock.createdAtMs);
              console.error(`Reclaimed stale project lock ${this.#lockPath} (age ${age} ms)`);
            }
          } catch (reclaimError) {
            if (!isErrorCode(reclaimError, "ENOENT")) {
              if (isLockContentionError(reclaimError, this.#platform === "win32"))
                throw new HistoryConflictError(this.#lockContentionMessage(lock), "lock");
              throw reclaimError;
            }
          } finally {
            await this.#releaseOwnedReclaimMarker(reclaimPath, reclaimerToken, lock);
          }
          await this.#waitForLock(lock, deadline, signal);
          continue;
        }
        await this.#waitForLock(lock, deadline, signal);
      }
    }
    let result: T;
    try {
      throwIfRequestAborted(signal);
      result = await operation();
    } catch (error) {
      await handle.close().catch(() => undefined);
      // Cleanup must never replace the operation's own outcome. Releasing the lock inside a
      // `finally` did exactly that: a lock-release failure after a committed replacement
      // overwrote `commit_outcome_unknown` with a raw filesystem error, so the caller was told a
      // committed write had simply failed and lost the code that resolves it by idempotent retry.
      // The stranded lock is still reported, just not in place of the outcome.
      await this.#releaseOwnedLock(token).catch((releaseError: unknown) => {
        const detail = releaseError instanceof Error ? releaseError.message : String(releaseError);
        console.error(`Could not release project lock ${this.#lockPath}: ${detail}`);
      });
      throw error;
    }
    await handle.close().catch(() => undefined);
    await this.#releaseOwnedLock(token);
    return result;
  }

  async #assertContendedLockPathIsSafe(): Promise<void> {
    try {
      const metadata = await lstat(this.#lockPath);
      if (!metadata.isFile() || metadata.isSymbolicLink()) {
        throw new Error("Project lock path is not a non-symlink regular file");
      }
      if (metadata.size > MAX_LOCK_METADATA_BYTES)
        throw new McpServiceError(
          "validation_failed",
          `Project lock metadata exceeds ${MAX_LOCK_METADATA_BYTES} bytes`,
        );
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return;
      if (isLockContentionError(error, this.#platform === "win32"))
        throw new HistoryConflictError(this.#lockContentionMessage(undefined), "lock");
      throw error;
    }
  }

  async #readLockMetadata(): Promise<Record<string, unknown> | undefined> {
    try {
      const noFollow = constants.O_NOFOLLOW ?? 0;
      const handle = await open(this.#lockPath, constants.O_RDONLY | noFollow);
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size > MAX_LOCK_METADATA_BYTES) return undefined;
        // Read every write path takes: a lock file that grew past its stat must not be
        // materialised in full just to be discarded. Oversize means it is not one of ours.
        const bytes = await readAtMost(handle, MAX_LOCK_METADATA_BYTES);
        if (bytes === undefined) return undefined;
        let parsed: unknown;
        try {
          parsed = JSON.parse(bytes.toString("utf8")) as unknown;
        } catch {
          return undefined;
        }
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : undefined;
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return undefined;
      throw error;
    }
  }

  async #contendedLock(): Promise<ContendedLock | undefined> {
    try {
      const metadata = await lstat(this.#lockPath);
      const parsed = await this.#readLockMetadata();
      const parsedExpiry = parsed?.expiresAt;
      const expiresAt =
        typeof parsedExpiry === "number" && Number.isFinite(parsedExpiry)
          ? parsedExpiry
          : metadata.mtimeMs + this.#staleLockMs;
      const parsedCreatedAt = parsed?.createdAt;
      const parsedCreatedAtMs =
        typeof parsedCreatedAt === "string" ? Date.parse(parsedCreatedAt) : Number.NaN;
      return {
        metadata: parsed,
        createdAtMs: Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : metadata.mtimeMs,
        expiresAt,
        identity:
          typeof parsed?.token === "string"
            ? parsed.token
            : metadata.size === 0
              ? { size: 0, mtimeMs: metadata.mtimeMs }
              : undefined,
      };
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return undefined;
      if (isLockContentionError(error, this.#platform === "win32"))
        throw new HistoryConflictError(this.#lockContentionMessage(undefined), "lock");
      throw error;
    }
  }

  async #waitForLock(
    lock: ContendedLock | undefined,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    if (Date.now() >= deadline)
      throw new HistoryConflictError(this.#lockContentionMessage(lock), "lock");
    await abortableDelay(this.#retryDelayMs, signal);
  }

  async #releaseOwnedReclaimMarker(
    reclaimPath: string,
    reclaimerToken: string,
    lock: ContendedLock | undefined,
  ): Promise<void> {
    try {
      const noFollow = constants.O_NOFOLLOW ?? 0;
      const handle = await open(reclaimPath, constants.O_RDONLY | noFollow);
      let bytes: Buffer | undefined;
      try {
        bytes = await readAtMost(handle, MAX_LOCK_METADATA_BYTES);
      } finally {
        await handle.close();
      }
      // The markers this repository writes are ~150 bytes. An oversized one was written by
      // something else, so it is not ours to remove — and it must not be allocated to find out.
      if (bytes === undefined) return;
      const marker = JSON.parse(bytes.toString("utf8")) as {
        reclaimerToken?: unknown;
      };
      if (marker.reclaimerToken === reclaimerToken) await rm(reclaimPath, { force: true });
    } catch (error) {
      if (isErrorCode(error, "ENOENT") || error instanceof SyntaxError) return;
      if (isLockContentionError(error, this.#platform === "win32"))
        throw new HistoryConflictError(this.#lockContentionMessage(lock), "lock");
      throw error;
    }
  }

  #lockContentionMessage(
    lock:
      | {
          metadata: Record<string, unknown> | undefined;
          expiresAt: number;
        }
      | undefined,
  ): string {
    const pid = lock?.metadata?.pid;
    const createdAt = lock?.metadata?.createdAt;
    const holder =
      (typeof pid === "number" || typeof pid === "string") && typeof createdAt === "string"
        ? ` held by pid ${String(pid)} since ${createdAt};`
        : "";
    const expiry =
      lock === undefined ? "its lease expires" : `the lock expires at ${lock.expiresAt}`;
    const windowsHint =
      this.#platform === "win32"
        ? " If this persists, inspect permissions and processes or antivirus holding the observed lock; Windows permission errors can also mean a file is still open or pending deletion."
        : "";
    return `Could not acquire project lock ${this.#lockPath};${holder} if that process is dead, ${expiry} or may be removed manually.${windowsHint}`;
  }

  async #releaseOwnedLock(token: string): Promise<void> {
    const lock = await this.#readLockMetadata();
    if (lock?.token === token) await rm(this.#lockPath, { force: true });
  }
}

function boundedDuration(value: number, name: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum)
    throw new McpServiceError(
      "validation_failed",
      `${name} must be a positive integer no greater than ${maximum}`,
    );
  return value;
}

function boundedProjectBytes(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1_024 || value > MAX_PROJECT_BYTES)
    throw new McpServiceError(
      "validation_failed",
      `maxProjectBytes must be between 1024 and ${MAX_PROJECT_BYTES} bytes`,
    );
  return value;
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isLockContentionError(error: unknown, windowsLockContext = false): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    (LOCK_CONTENTION_ERROR_CODES.has(error.code) ||
      (windowsLockContext && (error.code === "EACCES" || error.code === "EPERM")))
  );
}

function lockIdentitiesEqual(
  current: LockIdentity | undefined,
  stale: LockIdentity | undefined,
): boolean {
  if (current === undefined || stale === undefined || typeof current !== typeof stale) return false;
  return typeof current === "string"
    ? current === stale
    : current.mtimeMs === (stale as Extract<LockIdentity, object>).mtimeMs;
}

async function syncDirectory(directoryPath: string): Promise<void> {
  // Windows does not permit directory handles to be fsynced through Node.
  if (process.platform === "win32") return;
  const directory = await open(directoryPath, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
