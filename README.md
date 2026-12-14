# Ayrical RF Studio

Plan radio links on a map, inspect terrain and Fresnel clearance, and compare network scenarios.
The web planner, command line and Model Context Protocol (MCP) server work with the same portable
`.rfstudio` project files. You can import LINKPlanner, KML, KMZ, CSV and GeoJSON data.

The [example catalog](packages/catalog-data/README.md) uses fictional radios, antennas, performance
values and part numbers. Use measured or manufacturer-supplied data for engineering and purchasing.

## Run the web planner

For a shared workspace, follow the [Docker quick start](docs/self-hosting.md#build-the-image).
The server provides accounts, project history and a remote MCP endpoint.

For local files, use Node.js 22.17.1 or later in the 22.x series and pnpm 10.28.2.
Install [Rust 1.97.0 and Emscripten 4.0.23](packages/itm-wasm/README.md#build-and-use)
for the browser terrain model. With the SDK active, run these commands at the repository root.

```sh
pnpm install --frozen-lockfile
pnpm --filter @ayrical-rf/itm-wasm build
pnpm --filter @ayrical-rf/web build
pnpm --filter @ayrical-rf/web exec vite preview --host 127.0.0.1
```

Open the URL printed by Vite and choose **Open Studio**. The browser stores local projects
in its own storage. Save a project to disk before clearing site data or switching browsers.
See the [user guide](docs/user-guide.md) for terrain sources, file formats and recovery.

## Use the CLI or connect an agent

With Node.js, pnpm, Rust and a C++ compiler installed, build the CLI and inspect its commands.

```sh
pnpm install --frozen-lockfile
pnpm cli:build
node apps/cli/dist/cli.js --help
node apps/cli/dist/cli.js mcp --help
```

The [CLI installation guide](apps/cli/README.md#build-and-install) puts `rf-studio` on your PATH.
The [agent guide](docs/agent-guide.md) shows how to create a project, run calculations and undo edits.

## Data and updates

The local planner stores projects in the browser and in files you save. Online maps send
tile requests to their providers. When you request elevation, USGS receives the coordinates
along the path. On a shared server, the operator manages accounts, backups and access.
An MCP client can read the data you grant it access to. See the [agent guide](docs/agent-guide.md)
for read-only connections.

To update a local build, check out the desired revision, reinstall dependencies with the
frozen lockfile and rebuild. For shared installations, follow the [upgrade guide](docs/self-hosting.md#upgrade).

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md) for build checks, test data requirements and
the Developer Certificate of Origin. Report bugs in [GitHub Issues](https://github.com/Ayrical/ayrical-rf-studio/issues).
Use synthetic examples and remove customer data, credentials and private coordinates.
For data corrections or removal requests, include the file path, record ID and a public
source for the correction. Maintainers can then check the provenance and correct or remove
the affected records.

## License

Ayrical RF Studio source code is licensed under the [Apache License 2.0](LICENSE).
See [NOTICE](NOTICE), [third-party notices](THIRD_PARTY_NOTICES.md) and
[trademarks](TRADEMARKS.md) for attribution and separate terms for data and marks.
