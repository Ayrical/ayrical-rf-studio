# Ayrical RF Studio

Use the [agent guide](docs/agent-guide.md) to work with portable projects through
`rf-studio` or `rf-studio mcp`. Use `rf-studio <command> --help --json` for the command contract.
Agent writes require an actor ID, reason, idempotency key and noninteractive confirmation.
Pass imported bytes in a JSON source envelope. Use base64 for KMZ and LPP.

Use this repository’s GitHub Issues for work tracking.
Read [CONTRIBUTING.md](CONTRIBUTING.md) before editing the TypeScript and Rust workspace.
Keep credentials, customer projects and proprietary documents out of Git.
Build the [browser ITM engine](packages/itm-wasm/README.md) before running the web app.
Run `pnpm check`, `pnpm build` and the affected package tests.
After import, export or bundling changes, exercise the built CLI and MCP entry points with
real files, including the WASM-backed import paths. See the [MCP design](docs/mcp-design.md)
and the [KML/KMZ](docs/kml-kmz-migration.md) and [LINKPlanner](docs/lpp-migration.md) guides.
