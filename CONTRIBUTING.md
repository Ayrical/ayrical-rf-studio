# Contributing

## Quality gates

Before handing off a change, stage the intended bytes, format that index, and
then run the gates against the formatted working tree:

```bash
git add <paths>
pnpm format:staged
pnpm check
pnpm build
```

If the pre-commit hook later changes staged bytes, run the gates again before
pushing.

Changes to engineering calculations require reference fixtures, explicit units, input validation, documented model limitations, and tests for boundary/error behavior. Changes to project state require an event/audit representation and a tested reversal path. New import formats require malformed-input and redaction tests.

## Static project site

Run `pnpm --filter @ayrical-rf/web build:site` after installing dependencies to render
the landing page into `apps/web/dist-site/` for the GitHub Pages project path
`/ayrical-rf-studio/`. Check the CLI and agent links with JavaScript disabled.
This build is separate from the interactive web app and includes no project runtime.

## Developer Certificate of Origin

External contributions must include a `Signed-off-by` trailer. Create the
trailer with `git commit -s` (or add it manually with the same format):

```text
Signed-off-by: Full Name <email@example.com>
```

By signing off a contribution, you certify the Developer Certificate of Origin
(DCO) version 1.1:

```text
        Developer Certificate of Origin
        Version 1.1

        By making a contribution to this project, I certify that:

        (1) The contribution was created in whole or in part by me and I
            have the right to submit it under the open source license
            indicated in the file; or

        (2) The contribution is based upon previous work that, to the best
            of my knowledge, is covered under an appropriate open source
            license and I have the right under that license to submit that
            work with modifications, whether created in whole or in part
            by me, under the same open source license (unless I am
            permitted to submit under a different license), as indicated
            in the file; or

        (3) The contribution was provided directly to me by some other
            person who certified (1), (2) or (3) and I have not modified
            it.

        (4) I understand and agree that this project and the contribution
            are public and that a record of the contribution (including all
            personal information I submit with it, including my sign-off) is
            maintained indefinitely and may be redistributed consistent with
            this project or the open source license(s) involved.
```

## Formatting

`pnpm install` installs a Biome pre-commit hook, so a commit cannot fail CI on formatting alone. The hook applies `biome check --write` to your staged files and re-stages the result. Install it by hand with `pnpm hooks:install`, and run `pnpm format:staged` yourself when you commit through a tool that bypasses hooks or with `--no-verify`.

The hook rewrites only fully staged files. Partially staged files are reported and left alone, because formatting them would discard or silently stage your unstaged work — format those with `pnpm format` and stage them. The installer never replaces a `pre-commit` hook it did not write, and does nothing under CI. The hook is also inert in a checkout without `node_modules`, so committing from a fresh worktree before `pnpm install` still works.

## Source boundaries

- The supported graphical client is `apps/web/src/studio`, with one cloud transport. Native ITM
  and dataset-cache helpers remain supported by the CLI/MCP.
- UI code does not implement engineering formulas or persistence rules.
- Domain packages do not import React, MapLibre, Supabase, or MCP transports.
- MCP tools and file imports call the same domain commands used by the UI.
- Third-party datasets and catalog records retain source, version, license, and attribution metadata.

## Security

Do not commit credentials, customer exports, signing keys, production database dumps, or proprietary vendor documents. Test data must be synthetic, public, or explicitly sanitized.
