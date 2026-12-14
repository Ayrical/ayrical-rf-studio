#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const HOOK_MARKER = "ayrical-rf-studio managed hook";

// The guards keep the hook inert where it cannot run: Git shares one hooks directory across
// every worktree of a repository, so the hook fires in worktrees checked out at a revision
// that predates the script and in fresh worktrees that commit before `pnpm install`.
export const PRE_COMMIT_HOOK = `#!/bin/sh
# ${HOOK_MARKER}: installed by scripts/install-git-hooks.mjs, documented in CONTRIBUTING.md.
# Formats staged files so a commit cannot fail CI on formatting alone.
[ -f scripts/format-staged.mjs ] || exit 0
[ -f node_modules/.bin/biome ] || exit 0
exec node scripts/format-staged.mjs
`;

export function installGitHooks({ cwd = process.cwd() } = {}) {
  const located = spawnSync("git", ["rev-parse", "--git-path", "hooks"], { cwd, encoding: "utf8" });
  if (located.error || located.status !== 0) {
    return { installed: false, reason: "this directory is not a Git repository" };
  }

  const hooksDirectory = resolve(cwd, located.stdout.trim());
  const path = join(hooksDirectory, "pre-commit");
  if (existsSync(path) && !readFileSync(path, "utf8").includes(HOOK_MARKER)) {
    return { installed: false, path, reason: "an unmanaged pre-commit hook is already installed" };
  }
  if (existsSync(path) && readFileSync(path, "utf8") === PRE_COMMIT_HOOK) {
    return { installed: true, path, changed: false };
  }

  mkdirSync(hooksDirectory, { recursive: true });
  writeFileSync(path, PRE_COMMIT_HOOK);
  chmodSync(path, 0o755);
  return { installed: true, path, changed: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Runs from `prepare` on every install, so it reports problems instead of failing the install.
  try {
    if (process.env.CI) {
      process.stdout.write("Skipped Git hook installation: CI checks formatting directly.\n");
    } else {
      const outcome = installGitHooks();
      if (!outcome.installed) {
        process.stdout.write(
          `Skipped Git hook installation: ${outcome.reason}. Run \`pnpm format:staged\` manually.\n`,
        );
      } else {
        process.stdout.write(
          outcome.changed
            ? `Installed the Biome pre-commit hook at ${outcome.path}.\n`
            : "The Biome pre-commit hook is already up to date.\n",
        );
      }
    }
  } catch (error) {
    process.stdout.write(
      `Skipped Git hook installation: ${error instanceof Error ? error.message : error}\n`,
    );
  }
}
