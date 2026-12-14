# Self-hosting the Ayrical RF Studio server

A team that wants shared projects, organization
roles and a remote MCP endpoint runs the Ayrical RF Studio server itself. It is one container with one data
volume. The CLI, the local MCP server and portable project files never need it.

The server (`apps/server`, package `@ayrical-rf/server`) is the Hono app on Node 22. It serves the built
web app, the REST API under `/api/v1`, Better Auth under `/api/auth`, and
hosted MCP at `/mcp`. Everything it stores lives in one data directory: a SQLite database plus
content-addressed files.

## Requirements

- Docker with Compose v2.
- One VM or host. 2 vCPU and 4 GB of memory are expected to serve one organization of tens to low
  hundreds of active users. Writes are explicit commits, not keystrokes.
- A local disk for the data volume. SQLite's WAL mode does not work on network filesystems (NFS,
  SMB); do not put `/data` on one.
- A DNS name and a TLS reverse proxy for anything beyond localhost ([TLS](#tls-behind-a-reverse-proxy)).
- Optional: an SMTP account for invitation, password-reset and verification mail.

## Build the image

From the repository root:

```sh
docker build -t ayrical-rf-studio .
```

The multi-stage `Dockerfile` builds the browser NTIA ITM engine with the pinned Rust 1.97.0 and
Emscripten 4.0.23 toolchain, then the web app and the server bundle from the pnpm workspace. The first
build downloads both toolchains. Later builds reuse the dependency layers.

The runtime image is `node:22-slim` running as the non-root user `node`:

| Path | Contents |
|---|---|
| `/app/dist/server.js` | Server bundle (`node /app/dist/server.js` starts it) |
| `/app/migrations` | SQL migrations, applied at startup |
| `/app/web` | Built web app (`RF_STUDIO_WEB_DIR`) |
| `/data` | Volume: database, files, generated secret (`RF_STUDIO_DATA_DIR`) |

It exposes port 8080 and has a `HEALTHCHECK` that requests `GET /api/v1/instance`.

## Try it on localhost

Plain `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]`:

```sh
export RF_STUDIO_BOOTSTRAP_TOKEN="$(openssl rand -base64 32)"
docker run -d --name rf-studio -p 127.0.0.1:8080:8080 -v rf-studio-data:/data \
  -e RF_STUDIO_PUBLIC_URL=http://localhost:8080 \
  -e RF_STUDIO_BOOTSTRAP_TOKEN \
  ayrical-rf-studio
```

Then [bootstrap the owner](#bootstrap-the-owner) against `http://localhost:8080` and open
`http://localhost:8080/sign-in`. Use the same host name in the browser as in `RF_STUDIO_PUBLIC_URL`:
`127.0.0.1` and `localhost` are different origins for cookies.

## Run with Docker Compose

The repository's `docker-compose.yml` defines one service, `rf-studio`, built from the `Dockerfile`, with
the named volume `rf-studio-data` at `/data`, port 8080 published on loopback only, and its environment
read from `.env` next to the compose file. Create `.env`:

```sh
RF_STUDIO_PUBLIC_URL=https://studio.example.com
RF_STUDIO_BOOTSTRAP_TOKEN=<output of: openssl rand -base64 32>
# Optional email. Set both or neither.
# RF_STUDIO_SMTP_URL=smtps://studio%40example.com:app-password@smtp.example.com:465
# RF_STUDIO_EMAIL_FROM=Ayrical RF Studio <studio@example.com>
```

Start it and read the startup line:

```sh
docker compose up -d --build
docker compose logs rf-studio
```

A healthy start logs `Ayrical RF Studio server <version> listening on 0.0.0.0:8080 as <public URL> (data: /data)`.
Without SMTP it also logs that invitation links must be handed out from the API response. A
configuration or migration error logs `Ayrical RF Studio server cannot start: <reason>` and exits with status 78.

Keep `.env` out of version control and readable only by the operator: it holds the bootstrap token and
any SMTP password.

## Configuration

All configuration is environment variables, read once at startup.

| Variable | Default | Meaning |
|---|---|---|
| `RF_STUDIO_PUBLIC_URL` | required | The origin users type, such as `https://studio.example.com`. No path, query or credentials. Must be `https` unless the host is `localhost`, `127.0.0.1` or `[::1]`. The OAuth issuer, MCP resource, cookie scope, email links and Origin checks all derive from it. |
| `RF_STUDIO_DATA_DIR` | `./data` (`/data` in the image) | Database, files and generated secret. |
| `PORT` | `8080` | Listen port. |
| `HOST` | `0.0.0.0` | Listen address. |
| `RF_STUDIO_BOOTSTRAP_TOKEN` | unset | One-time owner bootstrap token, at least 16 characters. Bootstrap is refused without it. Remove it after bootstrapping. |
| `RF_STUDIO_AUTH_SECRET` | generated | Signs sessions and encrypts Better Auth secrets, at least 32 characters. If unset, a random secret is generated on first start at `<data>/secrets/auth-secret` (mode 0600) and reused. See [the auth secret](#the-auth-secret). |
| `RF_STUDIO_SMTP_URL` | unset | `smtp://` or `smtps://user:password@host:port`. URL-encode special characters in the user name and password (`@` is `%40`). |
| `RF_STUDIO_EMAIL_FROM` | unset | Sender, `Name <address>` or a bare address. Required with `RF_STUDIO_SMTP_URL`; set both or neither. |
| `RF_STUDIO_ORG_STORAGE_QUOTA_BYTES` | `10737418240` (10 GiB) | Blob storage (attachments, terrain COG uploads) per organization. A blob upload over the quota is refused with `quota_exceeded`. |
| `RF_STUDIO_WEB_DIR` | unset (`/app/web` in the image) | Built web app. Without it the server answers only the API, Better Auth and MCP. |
| `RF_STUDIO_TRUSTED_PROXIES` | unset | Comma-separated addresses or CIDR ranges of reverse proxies whose `X-Forwarded-For` is believed for rate limiting. Unset, the header is ignored and the TCP peer is the client. The compose file sets `172.16.0.0/12` for a proxy in Docker. |

The server rewrites every request onto `RF_STUDIO_PUBLIC_URL` before handling it, so forwarded `Host`
and scheme headers do not change issuers, cookies or Origin checks. Changing the public URL later
invalidates OAuth registrations and MCP connections made against the old origin; pick it once.

### The auth secret

The generated secret is part of the data directory, so a volume copy or a backup carries it. If you
set `RF_STUDIO_AUTH_SECRET` instead, it is not in the data directory: store it with your backups, because a
restored server needs the same value. Do not change the secret on an existing installation. Changing it
signs every user out, and the OAuth signing keys stored in the database are encrypted with it.

## Bootstrap the owner

A new server has no accounts and no public sign-up. The operator creates the first account, the
instance owner, with the bootstrap token:

```sh
curl --fail-with-body -sS https://studio.example.com/api/v1/bootstrap \
  -H 'Content-Type: application/json' \
  --data @- <<'JSON'
{
  "token": "<RF_STUDIO_BOOTSTRAP_TOKEN>",
  "email": "owner@example.com",
  "name": "Owner Name",
  "password": "<at least 8 characters>",
  "organization": { "name": "Example Networks", "slug": "example" }
}
JSON
```

The slug uses lowercase letters, digits and hyphens. A `201` response returns `{ "user", "organization" }`.
The owner account, its password, the first organization and the owner's membership are created in one
transaction, so a failure leaves nothing behind. The owner is an instance administrator (Better Auth
user role `admin`) and the organization's `owner`.

A wrong or missing token returns `403`; any request after a successful bootstrap returns `409`. Then
remove `RF_STUDIO_BOOTSTRAP_TOKEN` from `.env` and recreate the container with `docker compose up -d`.

Sign in at `https://studio.example.com/sign-in`.

## Organizations, roles and members

Organization roles are cumulative:

| Role | Can |
|---|---|
| `viewer` | Read projects, history and blobs |
| `reviewer` | Read; the server gives reviewers the same access as viewers |
| `editor` | Create projects, commit changes, upload blobs, use mutating MCP tools |
| `admin` | Editor, plus invite members and manage memberships |
| `owner` | Everything an admin can; Better Auth reserves changes to owner memberships for owners |

There are no seats or plan limits. Organizations cannot be deleted, because their project history is
append-only. Instance administrators can create further organizations with Better
Auth's `POST /api/auth/organization/create` (`{ "name", "slug" }`) from a signed-in session; the
creator becomes its owner. Other users cannot create organizations.

### Invite a member

The web app has no form for creating invitations yet; use the API from a signed-in owner or admin
session. Session-authenticated writes must carry `Origin: <RF_STUDIO_PUBLIC_URL>`, and delegated CLI or
MCP tokens cannot invite.

```sh
export RF_STUDIO_URL=https://studio.example.com
umask 077
JAR="$(mktemp)"

# Sign in; the session cookie lands in $JAR.
curl --fail-with-body -sS -c "$JAR" -H "Origin: $RF_STUDIO_URL" -H 'Content-Type: application/json' \
  --data '{"email":"owner@example.com","password":"<password>"}' \
  "$RF_STUDIO_URL/api/auth/sign-in/email"

# Organization IDs and your role in each.
curl --fail-with-body -sS -b "$JAR" "$RF_STUDIO_URL/api/v1/me"

curl --fail-with-body -sS -b "$JAR" -H "Origin: $RF_STUDIO_URL" -H 'Content-Type: application/json' \
  --data '{"email":"editor@example.com","role":"editor"}' \
  "$RF_STUDIO_URL/api/v1/orgs/<org-id>/invitations"

rm "$JAR"
```

The invitation response is `201 { "invitation", "url"?, "emailSent" }`. The link is
`<public URL>/accept-invitation?invitationId=<id>#token=<secret>`: the invitation ID is not a
credential (owners and admins can list IDs), the one-time secret after `#token=` is. The server keeps
only the secret's SHA-256; it works once and expires with the invitation, after 48 hours (Better
Auth's default). Inviting the same address again replaces the secret and the old link stops working.

- **Without SMTP:** `emailSent` is `false` and `url` is the link, returned this once only. Hand it to
  the invitee yourself, privately: holding it is enough to join as the invited address.
- **With SMTP:** the link is emailed to the invitee only, and the response has no `url`. If delivery
  fails, the request returns an error and the invitation stays pending; invite the address again to
  resend. It grants no membership.

An invitee who already has an account signs in, opens the link and accepts; the page sends the secret
to `POST /api/v1/invitations/<id>/accept` (browser session, account email must match). An invitee
without an account creates one for the invited address and joins in one step:

```sh
curl --fail-with-body -sS -H 'Content-Type: application/json' \
  --data '{"token":"<secret after #token=>","name":"Editor Name","password":"<at least 8 characters>"}' \
  "https://studio.example.com/api/v1/invitations/<invitation-id>/sign-up"
```

It returns `201 { "user", "organization" }`. A wrong secret or an expired, used or unknown invitation
returns `404`; an address that already has an account returns `409` (sign in and accept instead). An
account created from a handed-out link is unverified: nothing proved the mailbox. One created from an
emailed link is verified. **Known gap:** the accept-invitation page has no sign-up form yet, so a new
invitee needs this API call or an administrator to run it with them.

Without SMTP, accepting, rejecting or listing invitations by email address (Better Auth's
`accept-invitation`, `reject-invitation` and `list-user-invitations`) is refused, because nothing
verified the address on any account; the link's secret is the only way in.

### Reset a password

With SMTP, users reset their own password at `/forgot-password`; a reset signs out the user's existing
sessions. Without SMTP, an instance administrator sets it through Better Auth's admin plugin from a
signed-in session (the cookie jar above):

```sh
curl --fail-with-body -sS -b "$JAR" -H "Origin: $RF_STUDIO_URL" -H 'Content-Type: application/json' \
  --data '{"userId":"<user-id>","newPassword":"<new password>"}' \
  "$RF_STUDIO_URL/api/auth/admin/set-user-password"

curl --fail-with-body -sS -b "$JAR" -H "Origin: $RF_STUDIO_URL" -H 'Content-Type: application/json' \
  --data '{"userId":"<user-id>"}' \
  "$RF_STUDIO_URL/api/auth/admin/revoke-user-sessions"
```

`GET /api/auth/admin/list-users` returns user IDs. Revoking sessions signs the user out of every
browser and ends their CLI and MCP access. Any password change (an administrator's, a reset, or the
user's own) and a ban (`POST /api/auth/admin/ban-user`) do the same: the user's refresh tokens and
consents are deleted and bearer tokens issued before the change are refused, so clients must log in
again. A user who changes their own password is also signed out of their other browser sessions.

Setting a password lets the administrator sign in as that user: it is impersonation in effect, so
protect the instance administrator's account like the host itself. Otherwise the role can only list
and read users, ban, and list or revoke sessions; Better Auth's impersonation endpoint, role changes,
and user creation and deletion are refused.

## Connect clients

### Browser

Users open `RF_STUDIO_PUBLIC_URL` and sign in. The planner saves through the server's verified ledger;
see the [user guide](user-guide.md) for saving, pending drafts and recovery.

### CLI

```sh
rf-studio login --server https://studio.example.com --set-default
rf-studio whoami
rf-studio cloud projects
```

Login uses the OAuth device flow: it prints a URL and a code to approve in the browser. The CLI has
no built-in server: pass `--server`, set `RF_STUDIO_CLOUD_URL`, or save a default with `--set-default` as
above. See the [CLI guide](../apps/cli/README.md#cloud-authentication).

### MCP clients

Add a remote (Streamable HTTP) MCP server at:

```text
https://studio.example.com/mcp
```

The first use opens the browser to sign in and approve the client. Clients register themselves
(OAuth dynamic client registration). One connection covers every project the user can reach:
`list_projects`, then a `projectId` on each project tool. `https://studio.example.com/mcp/<project-id>`
pins a connection to one project. Viewers and reviewers get read-only tools; editors and above can
write. Terrain and attachment tools are not offered over hosted MCP.

For example, in Claude Code:

```sh
claude mcp add --scope user --transport http rf-studio https://studio.example.com/mcp
```

Claude.ai custom connectors call the server from Anthropic's cloud, so they need a server reachable
from the internet; Claude Code, Codex and Cursor connect from the user's machine.

OAuth discovery is served at the origin root: `/.well-known/oauth-protected-resource` (also
`/.well-known/oauth-protected-resource/mcp`), `/.well-known/oauth-authorization-server/api/auth` (RFC 8414
form of the issuer `<public URL>/api/auth`), and `/.well-known/openid-configuration`. An unauthenticated
`/mcp` request answers `401` with a `WWW-Authenticate` header naming the resource metadata.

## TLS behind a reverse proxy

The container speaks plain HTTP. Terminate TLS in a reverse proxy and set `RF_STUDIO_PUBLIC_URL` to the
`https` origin users type. With Caddy, which obtains certificates automatically, a host `Caddyfile` is:

```caddyfile
studio.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

Or run Caddy in the same compose project (the repository's `docker-compose.yml` has this service
commented out):

```yaml
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    command: caddy reverse-proxy --from studio.example.com --to rf-studio:8080
    volumes:
      - caddy-data:/data
```

and add `caddy-data:` under `volumes:`. Ports 80 and 443 must be reachable for certificate issuance.

Keep the server's port private: publish it on loopback (as the compose file does) or not at all.
Better Auth rate-limits sign-in and other account endpoints per client address. That address is the
TCP peer unless the peer is listed in `RF_STUDIO_TRUSTED_PROXIES`; then the server walks the proxy's
`X-Forwarded-For` from the right to the first untrusted hop. Caddy appends the header by default. Set
`RF_STUDIO_TRUSTED_PROXIES` to your proxy's address (the compose file trusts Docker's `172.16.0.0/12`
range, which covers a proxy container and a host proxy reaching the loopback port through the Docker
gateway). That range covers every Docker bridge network on the host, so any container on the host
counts as a trusted proxy; if other containers run there, narrow it to your proxy container's
network or address. Anything that can connect from a trusted range can choose its own rate-limit
key, which is another reason to keep the port private. A trusted proxy that sends no
`X-Forwarded-For`, or an unparseable one, is treated as the client itself, so everyone behind it
shares one rate-limit bucket: make sure it appends the header. Proxies must not cap request bodies below 128 MiB (nginx's
default `client_max_body_size` is 1 MiB) and must not rewrite HTML responses.

## Data layout

Everything lives under `RF_STUDIO_DATA_DIR`:

| Path | Contents |
|---|---|
| `rfstudio.sqlite` (with `-wal`, `-shm`) | Accounts, sessions, OAuth clients and signing keys, organizations and members, invitations, the project and scenario index, ledger rows (transactions per revision, head state, submission receipts), blob index and storage quotas |
| `blobs/<org>/<project>/<sha256>` | Attachments and terrain COG uploads, content-addressed |
| `checkpoints/<org>/<project>/<sha256>.json` | Full project state at revision 0 and every 100th revision |
| `secrets/auth-secret` | Generated auth secret (mode 0600), unless `RF_STUDIO_AUTH_SECRET` is set |

The database runs in WAL mode with `synchronous=FULL` and foreign keys on, so an acknowledged commit
survives power loss. Files are written to a temporary file, fsynced, then renamed into place, and are
written before the database rows that reference them; temporary files a crash left behind are
removed at the next start. Recorded ledger rows are append-only. The server creates everything with
owner-only modes (directories `0700`, files `0600`); the image's `/data` is `0700`, owned by `node`.

## Back up and restore

The backup holds everything a restored server needs, including the auth secret and the OAuth signing
keys. Protect it like a credential, and keep a copy off the host.

**Offline.** Stop the server and copy the volume:

```sh
docker compose stop rf-studio
docker run --rm -v <project>_rf-studio-data:/data:ro -v "$PWD":/backup node:22-slim \
  tar -C /data -czf /backup/rf-studio-$(date +%F).tgz .
docker compose start rf-studio
```

Compose prefixes the volume with the project name (by default the directory name); `docker volume ls`
shows it.

**Online.** While the server runs:

```sh
docker compose exec rf-studio node /app/dist/server.js backup /data/backups/$(date +%F)
docker compose cp rf-studio:/data/backups/$(date +%F) ./rf-studio-backup-$(date +%F)
docker compose exec rf-studio rm -rf /data/backups/$(date +%F)
```

The command copies the database with SQLite's online backup API, then the `blobs`, `checkpoints` and
`secrets` trees. Files are content-addressed and never rewritten, so every row in the copied database
finds its file. The destination must be empty or absent. It copies only those four entries, so earlier
backups under `/data/backups` are not nested.

**Restore.** Stop the server, replace the volume contents with the backup, start it:

```sh
docker compose stop rf-studio
docker run --rm -v <project>_rf-studio-data:/data -v "$PWD/rf-studio-backup-2026-10-12":/backup:ro \
  node:22-slim sh -c 'find /data -mindepth 1 -delete && cp -a /backup/. /data/ && chown -R node:node /data'
docker compose start rf-studio
```

For an offline `.tgz` backup, extract it into the emptied volume instead of copying. Everything after
the backup was taken is lost: commits, uploads, accounts and sign-ins.

## Upgrade

```sh
docker compose exec rf-studio node /app/dist/server.js backup /data/backups/pre-upgrade-$(date +%F)
docker compose cp rf-studio:/data/backups/pre-upgrade-$(date +%F) ./
git pull                      # or check out the release you are moving to
docker compose up -d --build
docker compose logs rf-studio
```

Migrations in `/app/migrations` run at startup, in order, each in its own transaction, recorded with a
SHA-256 in `schema_migrations`. The server refuses to start if an applied migration's content changed or
if the database has a migration this build does not ship. That second case is a downgrade: an older
image cannot run on a newer database. Restore the pre-upgrade backup instead. Never edit
`schema_migrations` or reset the database to make an older image start.

## Single-node limits

The server runs on one node by design. Commits for a project are serialized by an in-process lock and
written in one SQLite transaction, so **do not run two containers on one volume**, and do not scale the
service. It is not highly available: plan for restarts and restore from backup.

It is also one Node.js process with one event loop. SQLite calls are synchronous, and parsing and
validating a large request runs on that loop, so one heavy request delays every other request while
it runs. The limits below bound that work: a request body is refused before it is read past its
route's limit, project listings read only the index, pulls are paged by size, and an import replays
history in steps that let other requests through.

Expected capacity is one organization of tens to low hundreds of active users on 2 vCPU and 4 GB.
Disk use is the database, plus blobs (bounded by `RF_STUDIO_ORG_STORAGE_QUOTA_BYTES` per organization),
plus checkpoints, plus any backups kept on the same disk.

| Limit | Value |
|---|---|
| Blob upload body | 100 MiB |
| Commit body (state + events + envelope) | 61 MiB |
| Project creation or import body | 128 MiB |
| Hosted MCP request body (10 MiB of source text, JSON-escaped) | 61 MiB |
| Any other request body | 1 MiB |
| Project state | 50 MiB |
| One transaction's events | 10 MiB |
| Transactions in one import | 10,000 |
| Project state replayed by one import | 1 GiB in total |
| One pull page | 200 commits or 16 MiB of transactions |

## Operating notes

- **Health.** `GET /api/v1/instance` returns `{ "kind": "rfstudio-server", "apiVersion": "v1",
  "version": "<server version>" }` without authentication. The image's healthcheck uses it.
- **Email failures.** Delivery failures log `Authentication email delivery failed` with a stage and
  provider status only, never addresses, tokens or links. Password-reset and verification requests
  answer the same way for known and unknown addresses, including during provider outages.
- **Rejected writes.** Every commit is checked against the expected revision (a stale one gets `409
  revision_conflict` with `currentRevision`), replayed through `project-core`, and verified by checksum
  and SHA-256. A client that lost a response retries with the same transaction ID and gets the original
  result; the browser keeps an unconfirmed edit as a pending draft until it is reconciled.
- **Bootstrap token.** Leave it unset after bootstrap. With it unset, `POST /api/v1/bootstrap` is
  refused.

## Develop against a local server

Build the ITM engine (see [the WASM package](../packages/itm-wasm/README.md) for the pinned SDK), the
web app and the server, then run it from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm --filter @ayrical-rf/itm-wasm build
pnpm --filter @ayrical-rf/web build
pnpm --filter @ayrical-rf/server build
RF_STUDIO_PUBLIC_URL=http://localhost:8080 RF_STUDIO_DATA_DIR=/tmp/rf-studio-data \
  RF_STUDIO_WEB_DIR=apps/web/dist RF_STUDIO_BOOTSTRAP_TOKEN=local-development-token \
  node apps/server/dist/server.js
```

For the Vite dev server (`pnpm --filter @ayrical-rf/web dev`, `http://127.0.0.1:4174`, proxying `/api` to
port 8080), start the server with `RF_STUDIO_PUBLIC_URL=http://127.0.0.1:4174`: the browser's requests and
their Origin come from the dev server.

Server tests run with `pnpm --filter @ayrical-rf/server test`. The built-browser qualifications are
`pnpm --filter @ayrical-rf/server test:browser` (sign-in, consent, device flow) and
`pnpm --filter @ayrical-rf/server test:planner-browser` (the planner).
