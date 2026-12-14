# Ayrical RF Studio

![A radio link between two forested mountain ridges at sunset](apps/web/public/ridge-link.webp)

Plan fixed wireless networks from the command line. Calculate point-to-point link budgets,
check Fresnel zone clearance and estimate path loss over terrain with NTIA ITM (Longley–Rice).
Use the web planner for maps and profiles, or give an AI agent access through the local
Model Context Protocol (MCP) server. All three use portable `.rfstudio` files.

[First link budget](docs/first-link.md) · [Agent guide](docs/agent-guide.md) · [LLM index](llms.txt) · [Web planner](#run-the-web-planner) · [Self-hosting](docs/self-hosting.md)

## Start with the CLI

Use Node.js 22.17.1 or later in 22.x, pnpm 10.28.2, Rust 1.97.0 and a C++ compiler.
Build from source without an account.

```sh
git clone https://github.com/Ayrical/ayrical-rf-studio.git
cd ayrical-rf-studio
pnpm install --frozen-lockfile
pnpm cli:build
node apps/cli/dist/cli.js --help
node apps/cli/dist/cli.js rf calculate link --help --json
```

Try the [5.8 GHz worked example](docs/first-link.md) or [install `rf-studio` on your PATH](apps/cli/README.md#build-and-install).
The [example catalog](packages/catalog-data/README.md) contains fictional equipment. Use verified
radio and antenna specifications for engineering and purchasing.

## Choose a workflow

| Task | Start here |
| --- | --- |
| Check a path over a ridge | [Terrain profiles](docs/browser-terrain.md) and [point-to-point ITM](docs/ntia-itm-integration.md) |
| Model rain and multipath | [Propagation and outage](docs/propagation-outage.md) |
| Compare point-to-multipoint links | [PMP evaluation](docs/pmp-evaluation.md) |
| Bring in an existing network | [LINKPlanner](docs/lpp-migration.md), [KML or KMZ](docs/kml-kmz-migration.md), CSV or GeoJSON |
| Have an agent inspect a saved project | [Local MCP and CLI recipes](docs/agent-guide.md) |

The area coverage preview and scalar link budget assume free space. Use terrain analysis
to evaluate obstructions. Save and close a browser project before editing its file in the CLI,
then reopen the updated file. The local browser keeps its own working copy.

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

## Data and updates

The local planner stores projects in the browser and in files you save. Online maps send
tile requests to their providers. When you request elevation, USGS receives the coordinates
along the path. On a shared server, the operator manages accounts, backups and access.
An MCP client can read the data you grant it access to. See the [agent guide](docs/agent-guide.md)
for read-only connections.

To update a local build, check out the desired revision, reinstall dependencies with the
frozen lockfile and rebuild. For shared installations, follow the [upgrade guide](docs/self-hosting.md#upgrade).

## Design direction

The [architecture review](docs/architecture-review.md) evaluates a single local workspace for the CLI, map and agents, plus an optional SPLAT! adapter. These are proposals.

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
