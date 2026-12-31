# Getting started

Set up a local development environment for Business OS on Linux or WSL2. When you finish, the core infrastructure runs in Docker Compose behind Caddy over HTTPS, database migrations and ZITADEL roles are seeded, and the API, worker, staff workspace, and portal respond on `https://*.localhost`.

## Scripted setup and workflows (Linux and Windows WSL2)

Three helper scripts wrap the setup, dev launch, and production build steps with per-machine prompts (all with safe defaults; pass `--yes` to accept defaults non-interactively):

- **Devtools setup & build** (`bash infra/scripts/build-devtools.sh` or `pnpm build:devtools`): checks/installs prerequisites (`dev-machine-setup.sh`), creates `.env`, installs dependencies, builds packages and apps with `BOS_BUILD_PROFILE=dev`, starts the core Docker stack, exports and optionally trusts the local CA (including Windows `trust-dev-ca.ps1` when on WSL2), migrates PostgreSQL, and seeds ZITADEL + dev personas.
- **Run dev environment** (`bash infra/scripts/run-dev.sh` or `pnpm dev:run`): ensures core containers are running, exports absolute paths for `.dev/` files, and launches API, Worker, Workspace, and Portal in foreground (Ctrl+C stops all), background (`--bg`, logs in `.dev/logs/`), compiled devtools (`--compiled`), Docker (`--docker`), or one service per terminal (`run-dev.sh <api|worker|workspace|portal>`).
- **Production build & verify** (`bash infra/scripts/build-prod.sh` or `pnpm build:prod`): compiles with `BOS_BUILD_PROFILE=production`, proves zero dev routes or markers remain, checks container image digest pins, and builds/verifies the production Docker images.

For manual step-by-step control, follow sections 1–6 below.

## Prerequisites

Install these tools before you start:

- Linux or Ubuntu on WSL2. On WSL2, keep your clone on the native Linux filesystem rather than a mounted Windows drive so Docker binds and file watchers stay fast and reliable.
- Node.js 24 (`>=24.0.0`, see `.nvmrc`).
- pnpm 11 (`11.29.0`, pinned in `package.json`).
- Docker Engine with Compose v2 (`docker compose`).
- OpenSSL, `curl`, and `jq` (used for secret generation and core health checks).
- A host firewall that lets Docker containers reach DNS. The `clamav` container downloads virus signatures over the `egress` network, so it needs to resolve names. On a host with `ufw` or another default-deny firewall, allow DNS (port 53, UDP and TCP) from the Docker bridge address ranges, or pin the `egress` network to a subnet your firewall already allows. Docker hands out new subnets as networks are created, so a rule for one stack's current subnet can stop matching after a rebuild.

On Ubuntu, you can install Docker, Node.js 24, and pnpm 11 with the setup script:

```bash
bash infra/scripts/dev-machine-setup.sh
```

If you used that script, load the project Node 24 environment in each new shell before running `pnpm`:

```bash
source infra/scripts/env.sh
```

## 1. Create the environment file

Generate `.env` from `.env.example` with fresh random development secrets:

```bash
bash infra/scripts/make-dev-env.sh
```

The script copies `.env.example` to `.env` with mode `600`, replaces every placeholder secret, and adds required keys (`VALKEY_PASSWORD`, `SESSION_ENC_KEY`, `PORTAL_SESSION_ENC_KEY`, `DOCS_LINK_SECRET`, `FIELD_ENC_KEYS`, `PGBACKREST_REPO1_CIPHER_PASS`, and `RESTIC_PASSWORD`) without overwriting keys you already set. It is safe to run again after pulling new environment variables.

Keep these rules in mind:

- Never commit `.env`. Only `.env.example` belongs in git.
- Do not change `ZITADEL_MASTERKEY` (exact 32 characters) or `PGBACKREST_REPO1_CIPHER_PASS` after first boot. Existing encrypted ZITADEL records and pgBackRest backups cannot be read with a different key.
- Every `docker compose` command must pass `--env-file .env` from the repository root because Compose resolves relative paths from `infra/compose/`. The `pnpm stack:*` scripts pass this flag for you.

## 2. Install packages and build

Install workspace dependencies and compile the shared packages and seed CLI:

```bash
pnpm install --frozen-lockfile
pnpm build
```

`pnpm build` compiles `@bos/contracts`, `@bos/db`, `@bos/locale`, `@bos/money-rules`, `@bos/pm-core`, `@bos/people-rules`, `@bos/seed-zitadel`, `@bos/api`, `@bos/workspace`, `@bos/portal`, and `@bos/docs` in dependency order.

`pnpm install` also points git at `.githooks` (`core.hooksPath`), so every `git push` runs `tools/check-public-repo.mjs` on what is pushed and refuses internal files, private hostnames and `*wip-t3-*` branches. Skip it in an emergency with `git push --no-verify`.

## 3. Start the infrastructure stack

Start the `core` Compose profile:

```bash
pnpm stack:up
```

This builds the PostgreSQL 16 image (with pgBackRest) and the custom ZITADEL Login V2 image, then starts `postgres`, `backup-scheduler`, `valkey`, `zitadel-api`, `zitadel-login`, `caddy`, and `mailpit`. First startup takes 2 to 5 minutes while ZITADEL initializes its database.

To include ClamAV antivirus scanning for document uploads, start with the `files` profile instead (ClamAV requires roughly 1.8 GiB of container memory and downloads signatures on first boot):

```bash
pnpm stack:up:files
```

### Compose profiles reference

| Profile | Services                                                                                           | Purpose                                                                 |
| ------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `core`  | `postgres`, `backup-scheduler`, `valkey`, `zitadel-api`, `zitadel-login`, `caddy`, `mailpit` (dev) | Required backing services and local HTTPS proxy                         |
| `files` | `clamav`                                                                                           | Optional antivirus scanner for uploaded files (`127.0.0.1:3310` in dev) |
| `app`   | `migrate`, `api`, `worker`, `workspace`, `portal`, `gotenberg`                                     | Containerized application services and PDF renderer                     |
| `tools` | `seed-zitadel`, `k6`, `restore-drill`                                                              | One-shot provisioning, load testing, and backup restore drills          |
| `obs`   | `prometheus`                                                                                       | Optional local Prometheus scraper (`127.0.0.1:19090` in dev)            |

## 4. Export and trust the local CA certificate

Caddy terminates HTTPS for `*.localhost` using its own internal Certificate Authority (CA). Export the root certificate to `.dev/caddy-root.crt`:

```bash
bash infra/scripts/export-dev-ca.sh
```

Node processes read this file via `NODE_EXTRA_CA_CERTS`. Because `pnpm --filter` runs each app from its `apps/<name>` directory, export an absolute path (for example `export NODE_EXTRA_CA_CERTS="$PWD/.dev/caddy-root.crt"`, which `source infra/scripts/env.sh` and `infra/scripts/run-dev.sh` do automatically).

Trust `.dev/caddy-root.crt` in your browser so HTTPS pages load without warnings:

- **Linux**: Add `.dev/caddy-root.crt` to your system trust store (for example `/usr/local/share/ca-certificates/bos-caddy-root.crt` followed by `sudo update-ca-certificates`) and import it in Firefox if Firefox does not use enterprise roots.
- **macOS**: Import `.dev/caddy-root.crt` into Keychain Access and set it to Always Trust.
- **Windows with WSL2**: Run `powershell -ExecutionPolicy Bypass -File infra/scripts/trust-dev-ca.ps1` from PowerShell and restart your browser. For Firefox, import the file under **Certificates > Authorities** or set `security.enterprise_roots.enabled` to `true` in `about:config`.

If you delete the `caddy-data` Docker volume, Caddy generates a new CA and you must repeat this step.

## 5. Run database migrations and seed ZITADEL

Apply all Drizzle SQL migrations and run the tenancy schema check against local PostgreSQL (`127.0.0.1:5432`):

```bash
bash infra/scripts/migrate-dev.sh
```

Provision the ZITADEL project, roles, OIDC applications (Workspace and Portal), organizations, development personas, and Mailpit email provider:

```bash
pnpm seed
```

`pnpm seed` is idempotent and writes generated OIDC client IDs, webhook keys, and development personas to git-ignored files under `.dev/`:

- `.dev/zitadel.env` (OIDC issuer, audience, Workspace client ID, organisation ids; no secrets)
- `.dev/zitadel-api.env` (provisioner token and actions signing key; read by the API and the worker only)
- `.dev/zitadel-portal.env` (Portal client ID and client secret; read by the Portal only)
- `.dev/zitadel-workspace.env` (Workspace client secret; read by the Workspace and the API's MCP OAuth bridge)
- `.dev/personas.json` (development persona definitions used by the dev-only account switcher)
- `.dev/k6.env` (machine-user credentials for `pnpm perf:load`)

Verify the core stack, OIDC issuer resolution, PostgreSQL, Valkey, and Mailpit:

```bash
bash infra/scripts/check-core.sh
```

## 6. Run the applications

Choose either host development servers (faster iteration) or containerized services (closer to production).

### Option A: Run apps on the host

The development Compose overlay configures Caddy to forward `app.localhost` to `host.docker.internal:3000`, `api.localhost` to `host.docker.internal:3001`, and `portal.localhost` to `host.docker.internal:3002`.

The quickest way to run all four services on the host is:

```bash
# Foreground (Ctrl+C stops all 4):
bash infra/scripts/run-dev.sh

# Background (logs in .dev/logs/, stop with `bash infra/scripts/run-dev.sh stop`):
bash infra/scripts/run-dev.sh --bg

# Or run one service per terminal:
bash infra/scripts/run-dev.sh api
bash infra/scripts/run-dev.sh worker
bash infra/scripts/run-dev.sh workspace
bash infra/scripts/run-dev.sh portal
```

If you prefer running the raw commands manually in separate terminals from the repository root, load `.env`, `.dev/zitadel.env`, and absolute `.dev/` paths in each terminal before starting a process (because `pnpm --filter` changes directory to `apps/<name>`, relative paths like `.dev/caddy-root.crt` in `.env` will not resolve from there):

```bash
set -a
source .env
source .dev/zitadel.env
set +a
export NODE_EXTRA_CA_CERTS="$PWD/.dev/caddy-root.crt"
export BOS_DEV_PERSONAS_FILE="$PWD/.dev/personas.json"
export FILES_ROOT="$PWD/.dev/files"
```

If you started `pnpm stack:up` without ClamAV (`files` profile), also set `export DOCUMENTS_SCAN_MODE=off` in the API and worker terminals so uploads do not stay in quarantine.

Start each service in its own terminal. The API and the worker also need the identity secrets. The API also loads the Workspace client secret (`.dev/zitadel-workspace.env`) for its MCP OAuth bridge; the worker loads only `.dev/zitadel-api.env`. The web apps never get the API secrets:

```bash
# Terminal 1: NestJS HTTP API (listens on 0.0.0.0:3001)
set -a; source .dev/zitadel-api.env; source .dev/zitadel-workspace.env; set +a
pnpm --filter @bos/api start:dev

# Terminal 2: BullMQ background worker (metrics on :9465; requires `pnpm build` first)
set -a; source .dev/zitadel-api.env; set +a
METRICS_PORT=9465 pnpm --filter @bos/api start:worker

# Terminal 3: Staff Workspace (bind 0.0.0.0 so Caddy can reach it; do not pass `--` before `-H`)
set -a; source .dev/zitadel-workspace.env; set +a
pnpm --filter @bos/workspace dev -H 0.0.0.0
```

For the Customer and Vendor Portal, also load `.dev/zitadel-portal.env` after `.dev/zitadel.env` so the portal gets its own `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `SESSION_ENC_KEY`:

```bash
# Terminal 4: Customer and Vendor Portal (port 3002; do not pass `--` before `-H`)
set -a
source .env
source .dev/zitadel.env
source .dev/zitadel-portal.env
export SESSION_ENC_KEY="$PORTAL_SESSION_ENC_KEY"
export SESSION_ENC_KEY_ID="$PORTAL_SESSION_ENC_KEY_ID"
export OIDC_REDIRECT_URI="https://portal.localhost/auth/callback"
set +a
export NODE_EXTRA_CA_CERTS="$PWD/.dev/caddy-root.crt"
export BOS_DEV_PERSONAS_FILE="$PWD/.dev/personas.json"
pnpm --filter @bos/portal dev -H 0.0.0.0
```

Note that quotation, invoice, and purchase order PDF generation requires Gotenberg. To enable PDF rendering while running apps on the host, run Option B (`bash infra/scripts/app-up.sh`).

### Option B: Run apps in Docker containers

Build the application images first (use `--build-arg BOS_BUILD_PROFILE=dev` on Workspace and Portal if you want `/dev/personas` inside the containers):

```bash
docker build -f apps/api/Dockerfile -t bos/api:dev .
docker build -f apps/workspace/Dockerfile -t bos/workspace:dev .
docker build -f apps/portal/Dockerfile -t bos/portal:dev .
```

Start the `core` and `app` profiles with Caddy pointing at container upstreams:

```bash
WORKSPACE_UPSTREAM=workspace:3000 API_UPSTREAM=api:3001 PORTAL_UPSTREAM=portal:3000 \
  docker compose --env-file .env -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml \
  --profile core --profile app up -d --wait --wait-timeout 300
```

You can also run `bash infra/scripts/app-up.sh` to start the API, worker, workspace, and portal containers and verify their health endpoints.

## Local endpoints

| Service                    | URL                                  | Notes                                                             |
| -------------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| Staff Workspace            | `https://app.localhost`              | Redirects unauthenticated browsers to ZITADEL login               |
| Dev personas switcher      | `https://app.localhost/dev/personas` | Dev/devtools builds only; one-click sign-in as seeded accounts    |
| Customer and Vendor Portal | `https://portal.localhost`           | Customer pages at `/`, vendor pages at `/vendor`                  |
| HTTP API                   | `https://api.localhost`              | Health checks at `/health/live` and `/health/ready`               |
| Identity provider          | `https://auth.localhost`             | Login V2 UI at `/`, ZITADEL console at `/ui/console`              |
| Email catcher              | `https://mail.localhost`             | Captures all outbound development mail (SMTP on `127.0.0.1:1025`) |

## Stopping and resetting

Stop background host dev processes started by `run-dev.sh --bg`:

```bash
bash infra/scripts/run-dev.sh stop
```

Stop both background host dev processes and all running Docker containers while keeping database and backup volumes intact:

```bash
bash infra/scripts/run-dev.sh stop --stack
# or:
pnpm stack:down
```

If another Compose project is holding ports `80`, `443`, `5432`, `6379`, or `1025`, list running containers and stop that project:

```bash
docker ps --format 'table {{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Ports}}'
docker compose -p <other-project> down
```

Follow logs from the core and app containers:

```bash
pnpm stack:logs
```

To wipe every container and Docker volume (database, backups, ZITADEL state, uploaded files, and Caddy CA) and start completely fresh:

```bash
BOS_CONFIRM_NUKE=yes pnpm stack:nuke
```

## Troubleshooting

- **ZITADEL shows "Instance not found".** Always use `https://auth.localhost` with no port number. ZITADEL matches requests against its initialized external domain (`AUTH_HOST`).
- **Caddy returns 502 on `app.localhost`, `api.localhost`, or `portal.localhost`.** Verify that the host dev server is running and bound to `0.0.0.0` (`-H 0.0.0.0`, with no `--` before `-H`), not `127.0.0.1`. On Linux with `ufw` or another default-deny firewall, a timeout (`dial tcp 172.17.0.1:...: i/o timeout` in Caddy logs) means the firewall is blocking the Docker bridge from reaching host ports `3000`, `3001`, and `3002`; allow traffic from the Docker bridge interface/subnet to those ports, or run Option B (`bash infra/scripts/run-dev.sh --docker`). If you previously ran Option B (`app-up.sh`), recreate Caddy so it routes back to `host.docker.internal`: `docker compose --env-file .env -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml --profile core up -d --no-deps --wait caddy`.
- **Node fails with `self-signed certificate in certificate chain` or `Ignoring extra certs from .dev/caddy-root.crt`.** Confirm `.dev/caddy-root.crt` exists (`bash infra/scripts/export-dev-ca.sh`) and export an absolute path: `export NODE_EXTRA_CA_CERTS="$PWD/.dev/caddy-root.crt"`.
- **PostgreSQL logs archive command warnings on a fresh stack.** Before the first backup runs, PostgreSQL may log WAL archive errors until pgBackRest initializes its stanza (`bash infra/backup/backup.sh full`).
- **ClamAV signatures never update (`freshclam` logs `Can't query` or DNS errors) while uploads still scan.** The host firewall is dropping DNS from the `egress` network. Check the network's subnet with `docker network inspect <project>_egress --format '{{(index .IPAM.Config 0).Subnet}}'` and allow DNS from it, or set a fixed `subnet` for `egress` in a compose override that falls inside a range the firewall allows.
- **A container fails to become healthy.** Inspect container logs with `docker compose --env-file .env -f infra/compose/compose.yaml -f infra/compose/compose.dev.yaml --profile core logs --tail 100 <service>`.

## Next steps

- Read [Architecture](architecture.md) to see how the API, worker, portals, ZITADEL, and PostgreSQL fit together.
- Read [Features](features.md) for a module-by-module overview of roles and workflows.
