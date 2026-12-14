import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

import { formatStaged } from "./format-staged.mjs";
import { HOOK_MARKER, installGitHooks, PRE_COMMIT_HOOK } from "./install-git-hooks.mjs";

const repositoryRoot = resolve(import.meta.dirname, "..");
const temporaryDirectories = [];

function git(arguments_, cwd) {
  const result = spawnSync("git", arguments_, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${arguments_.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

// Repositories live outside the working tree: Biome rejects a nested root configuration, so a
// fixture created inside this repository would resolve the repository's own biome.json.
function repository() {
  const directory = mkdtempSync(join(tmpdir(), "format-staged-"));
  temporaryDirectories.push(directory);
  git(["init", "--quiet", "--initial-branch=main"], directory);
  writeFileSync(
    join(directory, "biome.json"),
    `${JSON.stringify({ formatter: { indentStyle: "space", indentWidth: 2, lineWidth: 100 } }, null, 2)}\n`,
  );
  return directory;
}

function stagedContent(directory, path) {
  return git(["show", `:${path}`], directory);
}

after(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("formats a fully staged file and re-stages the result", () => {
  const directory = repository();
  writeFileSync(join(directory, "config.json"), '{"b":2,   "a":1}\n');
  git(["add", "config.json"], directory);

  const outcome = formatStaged({ cwd: directory, root: repositoryRoot });

  // The commit must contain the formatted bytes, not merely the working tree: an unformatted
  // staged blob is exactly what fails the CI `check` gate.
  assert.deepEqual(outcome.checked, ["config.json"]);
  assert.equal(stagedContent(directory, "config.json"), '{ "b": 2, "a": 1 }\n');
  assert.equal(readFileSync(join(directory, "config.json"), "utf8"), '{ "b": 2, "a": 1 }\n');
});

test("leaves a partially staged file untouched so unstaged work is never committed", () => {
  const directory = repository();
  const path = join(directory, "partial.json");
  writeFileSync(path, '{"a":1}\n');
  git(["add", "partial.json"], directory);
  writeFileSync(path, '{"a":1}\n{"unstaged":true}\n');

  const outcome = formatStaged({ cwd: directory, root: repositoryRoot });

  assert.deepEqual(outcome.skipped, ["partial.json"]);
  assert.deepEqual(outcome.checked, []);
  assert.equal(readFileSync(path, "utf8"), '{"a":1}\n{"unstaged":true}\n');
  assert.equal(stagedContent(directory, "partial.json"), '{"a":1}\n');
});

test("passes over files Biome does not handle", () => {
  const directory = repository();
  writeFileSync(join(directory, "notes.txt"), "unformatted   by    design\n");
  git(["add", "notes.txt"], directory);

  const outcome = formatStaged({ cwd: directory, root: repositoryRoot });

  assert.deepEqual(outcome.checked, ["notes.txt"]);
  assert.equal(readFileSync(join(directory, "notes.txt"), "utf8"), "unformatted   by    design\n");
});

test("does nothing when the index is empty", () => {
  const directory = repository();

  assert.deepEqual(formatStaged({ cwd: directory, root: repositoryRoot }), {
    checked: [],
    skipped: [],
  });
});

test("installs an executable pre-commit hook", () => {
  const directory = repository();

  const outcome = installGitHooks({ cwd: directory });

  assert.equal(outcome.installed, true);
  assert.equal(outcome.changed, true);
  assert.equal(readFileSync(outcome.path, "utf8"), PRE_COMMIT_HOOK);
  // Windows filesystems have no POSIX execute bit and chmod is a no-op there, so only assert the
  // hook is executable where that mode actually applies.
  if (process.platform !== "win32") {
    assert.equal(statSync(outcome.path).mode & 0o111, 0o111);
  }
});

test("re-running the installer reports no change", () => {
  const directory = repository();
  installGitHooks({ cwd: directory });

  assert.equal(installGitHooks({ cwd: directory }).changed, false);
});

test("refuses to overwrite a pre-commit hook it does not own", () => {
  const directory = repository();
  const path = join(directory, ".git", "hooks", "pre-commit");
  writeFileSync(path, "#!/bin/sh\necho custom\n");

  const outcome = installGitHooks({ cwd: directory });

  assert.equal(outcome.installed, false);
  assert.match(outcome.reason, /unmanaged/);
  assert.equal(readFileSync(path, "utf8"), "#!/bin/sh\necho custom\n");
});

test("the hook stays inert where the formatter script or its dependencies are absent", () => {
  // Git shares one hooks directory across worktrees, so the hook runs against revisions that
  // predate scripts/format-staged.mjs — and in fresh worktrees that commit before
  // `pnpm install`, where a hard failure would block the commit outright.
  assert.match(PRE_COMMIT_HOOK, /\[ -f scripts\/format-staged\.mjs \] \|\| exit 0/);
  assert.match(PRE_COMMIT_HOOK, /\[ -f node_modules\/\.bin\/biome \] \|\| exit 0/);
  assert.ok(PRE_COMMIT_HOOK.includes(HOOK_MARKER));
});
