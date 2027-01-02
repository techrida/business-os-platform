# Business OS Testing Diagnostics

Status: **Implemented (default off)** · Baseline `v0.8.11` · Branch `kuu/testing-telemetry-plan`

## Decisions in effect (2027-01-02)

1. **Telemetry opt-in and data scope**
   - Every user has a `telemetry_opt_in` preference (`app.users.telemetry_opt_in`, default `true` on production accounts) toggleable under **Settings → Telemetry** with a **Learn more** disclosure listing exactly what is collected.
   - Passwords, API keys, OIDC/access/refresh/ID/step-up tokens, cookies, `Authorization` headers, PEM private keys, and secret-shaped strings are **always** scrubbed (`[REDACTED-SECRET]`) before queueing and again before storage.
   - Non-secret business fields (e.g., `lead.title`, `lead.companyName`, `quotation.amount`, `invoice.dueDate`) are retained only while the user is opted in (or in `synthetic` mode), stored in 24-hour hourly-partitioned `diag.synthetic_values`.
2. **Storage topology (`crestiaOS` single-host profile)**
   - Dedicated `bos_diag` PostgreSQL 16 database on the existing `bos-postgres-1` instance with **`UNLOGGED` daily-partitioned tables** (`diag.event`, `diag.ops`) and **hourly-partitioned `UNLOGGED` table** (`diag.synthetic_values`).
   - Zero extra container RAM (keeps X250 inside its `5,632 MiB` cap), zero WAL / pgBackRest bloat, survives clean restarts, truncates only on unclean crash.
   - `packages/db/src/diagnostics/client.ts` refuses any connection URL whose database name is not `bos_diag` or `*_diag`.
3. **Activation governance**
   - Default off (`DIAG_ACTIVITY_MODE=off`).
   - Hard end date: `2027-01-31T23:59:00.000Z` (`ACTIVITY_HARD_END_UTC`).
   - Activation lease ≤ 7 days; browser lease ≤ 60 s; policy cache ≤ 5 s; fail-closed on missing/invalid/expired/unreachable policy.
   - Retention: metadata 7 days (UTC daily partition `DROP`), opted-in/synthetic business values 24 hours (UTC hourly partition `DROP`).
   - Access: `diagnostics.{read,portal.read,values.read,export,manage}` are Founder-only by default **and** require explicit runtime enrollment in `DIAG_OPERATOR_SUBS`.
   - Transport: BFF → API private internal listener (`activity-listener.ts`) with mutual TLS in production, zero `@Public()` exemption, zero user JWT forwarding, zero business `PG_POOL` queries on warm batches.
   - MCP isolation: `/v1/diagnostics/*` and `/v1/telemetry/*` are explicitly blocked in `validateApiPath` (`apps/api/src/modules/mcp/mcp.server.service.ts`).

## Kill switch & rollback

- Set `bos:diag:policy:disabled = 1` in Valkey (or call `POST /v1/diagnostics/policy` with `disabled: true`) to halt intake across all tabs within 60 s.
- Set `DIAG_ACTIVITY_MODE=off` and restart API/Workspace/Portal to disable completely without touching business data or dropping diagnostic tables.

## Pending cross-model reviews (after Codex quota resets)

- Neon (`gemini-4-neon`) and Codex (`gpt-6.3-astra`) reviews are queued for all commits on `kuu/testing-telemetry-plan` (U0–U7) once quota resets, plus live Docker/Playwright/compiled-bundle U8 checks on an isolated synthetic stack.
