#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

function git(arguments_, cwd) {
  const result = spawnSync("git", arguments_, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `git ${arguments_.join(" ")} failed with exit code ${result.status}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

function nulSeparated(output) {
  return output.split("\0").filter(Boolean);
}

// Resolve Biome's Node launcher (@biomejs/biome/bin/biome), not the platform `.bin` shim.
// spawnSync cannot exec a Windows `.cmd` without a shell, and using a shell would break paths
// containing spaces; invoking the launcher through this process's Node binary avoids both.
export function biomeBinary(root = packageRoot) {
  const launcher = join(root, "node_modules", "@biomejs", "biome", "bin", "biome");
  if (!existsSync(launcher)) {
    throw new Error(`Biome is not installed at ${launcher}. Run \`pnpm install\` first.`);
  }
  return launcher;
}

/**
 * Applies Biome's formatting and safe fixes to the staged snapshot, then re-stages the result.
 *
 * Only fully staged files are rewritten. A partially staged file's working-tree content differs
 * from what the commit will contain, so formatting it would either discard the developer's
 * unstaged work or silently stage it; those files are reported instead and left untouched.
 *
 * Paths are handed to Biome rather than checked through `--stdin-file-path`, because stdin mode
 * bypasses the `files.includes` exclusions in biome.json and would flag tracked-but-excluded
 * fixtures such as docs/parity/evidence.
 */
export function formatStaged({ cwd = process.cwd(), root = packageRoot } = {}) {
  const repository = git(["rev-parse", "--show-toplevel"], cwd).trim();
  const staged = nulSeparated(
    git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"], repository),
  );
  if (staged.length === 0) {
    return { checked: [], skipped: [] };
  }

  const hasUnstagedChanges = new Set(nulSeparated(git(["diff", "--name-only", "-z"], repository)));
  const checked = staged.filter((path) => !hasUnstagedChanges.has(path));
  const skipped = staged.filter((path) => hasUnstagedChanges.has(path));

  if (checked.length > 0) {
    const result = spawnSync(
      process.execPath,
      [
        biomeBinary(root),
        "check",
        "--write",
        "--no-errors-on-unmatched",
        "--files-ignore-unknown=true",
        ...checked,
      ],
      { cwd: repository, stdio: "inherit" },
    );
    if (result.error) {
      throw result.error;
    }
    // These paths had no unstaged changes, so `git add` can only pick up Biome's own edits.
    git(["add", "--", ...checked], repository);
    if (result.status !== 0) {
      throw new Error(
        "Biome reported problems it could not fix automatically. Fix them, stage the result, and commit again.",
      );
    }
  }

  return { checked, skipped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { checked, skipped } = formatStaged();
    if (skipped.length > 0) {
      process.stdout.write(
        `Left ${skipped.length} partially staged file(s) untouched; format them yourself before committing:\n${skipped
          .map((path) => `  ${path}\n`)
          .join("")}`,
      );
    }
    process.stdout.write(
      checked.length === 0
        ? "No fully staged files to format.\n"
        : `Applied Biome formatting and safe fixes to ${checked.length} staged file(s).\n`,
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  }
}
