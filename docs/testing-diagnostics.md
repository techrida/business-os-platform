# Testing diagnostics

Collection defaults to **off**. The account preference defaults to **on** for existing and new users. Those controls are independent. A saved preference grants no operator access and cannot turn on the service. Treat this feature as experimental until the release checks below pass.

## What a tester can do

Open **Settings → Telemetry** in Workspace or **Telemetry** in your portal profile and choose whether to share testing activity. Check that the saved choice survives a reload. If saving fails, report the failure and avoid entering sensitive information. Disabling collection stops future capture once the change propagates. It does not erase audit history or immediately delete earlier observations.

When a test fails, tell the operator the time, surface, page and last action. Include the request ID if the app shows one. Never paste a session cookie, credential, file contents or complete network log. A request can succeed while the form still fails to update. Check for the subsequent visible result or error before treating a save as successful.

## What operators should look for

Only named operators enrolled in `DIAG_OPERATOR_SUBS` with a current diagnostics grant can inspect the timeline. Founder is the only role seeded with those grants. Search within one organization and a narrow time range. Check the release and tab before correlating a request. Portal results, business values, exports and policy changes each require additional grants. Keep exports in approved restricted storage and apply the same expiry to every copy. The business audit trail remains authoritative for committed changes. Browser assertions and loss reports are untrusted.

* **Lead page after a deployment.** Compare the open document build with the serving build. Look for submit, the corresponding request, a missing action or stale-page signal, the recovery prompt and the eventual visible outcome. A missing server request or absent terminal event means the result is unknown. Never retry a mutation based on that absence alone.
* **Existing company and second project.** Distinguish a duplicate suggestion from a selection. Follow selection, project choice, validation and submission through to the new project ID in the business audit record. Confirm only one company exists. A dismiss or selection alone proves no write.
* **Portal file or quote.** Check the authorized party, attempted operation, permission decision, transfer result and rendered outcome. File names, file bodies, signed links and raw errors do not belong in diagnostics.

## Boundaries and lifecycle

* A test window lasts at most seven days and ends by **2027-01-31 23:59 UTC**. Browser leases last at most 60 seconds. Cached policy lasts at most five seconds. A missing policy, unresolved session, opt-out, environment mismatch or unavailable policy store must stop capture. Synthetic capture requires an explicitly enabled, isolated non-production synthetic environment.
* Use only approved business fields, such as a Lead title, company name, quotation amount or due date. Never capture credentials, authorization headers, tokens, cookies, private keys, keystrokes, arbitrary text fields or raw request bodies. Validate before queueing and again at intake. Do not enable collection if a canary reaches a transport, log, export or database.
* The web server verifies session scope and forwards a bounded batch over mutual TLS (Transport Layer Security with certificates on both sides). Use a dedicated issuing authority per environment. Require exactly one client certificate DNS name, either `workspace.bos.internal` or `portal.bos.internal`. Keep the listener private with no published host port or public reverse proxy route. Never forward a user token. The internal contract is in [activity.openapi.yaml](internal/activity.openapi.yaml). The universal tool must reject diagnostics, telemetry and preference endpoints.
* Use a separate `bos_diag` database on the existing PostgreSQL instance. Use an isolated migration role and restricted runtime access. The tables are unlogged. They survive normal restarts and deployments with the volume intact, but a crash may truncate them and backups cannot be relied on for recovery. They still use disk, connections, shared memory and processor time. Keep capacity for the business workload.
* Metadata expires after seven days and approved values after 24 hours. Enforce expiry on reads independently of partition cleanup. Schedule maintenance even when collection is disabled. Check daily and hourly partitions across UTC rollover and verify that the oldest partition clears. Never use the business migration URL for these operations.
* Intake alerts are local to the process. Check the first missing action, three failures of one class on a route in five minutes, losses above 1% with at least 100 observations, and slow intake across two consecutive five-minute windows. Restarting the process loses this alert state. No external notifications are authorized.

## Stop and rollback

Use the emergency disable control or set the shared Valkey key `bos:diag:policy:disabled` to `1` through the authorized operations channel. Confirm rejection at intake and confirm that existing tabs stop sending within a lease. Leave the switch engaged if a check fails. Return API, Workspace and Portal to `DIAG_ACTIVITY_MODE=off` through the normal release process. Keep cleanup running. Roll back the application image if necessary, preserving the account preference column and audit records. Never drop business tables to roll back diagnostics.

## Release checks

Use an isolated fixture with synthetic users. Run the migration twice and run the checks after each pass. Inject the dedicated database URL through the test runner, never a command argument or log.

```sh
node tools/pin-migrations.mjs --check
node tools/activity/inventory.mjs --check
node tools/activity/gen-routes.mjs --check
bash tools/activity/check-isolation.sh
node tools/openapi/build.mjs --check
node packages/db/dist/diagnostics/migrate.js
node packages/db/dist/diagnostics/checks.js
node --test tools/policy/valkey-acl.test.mjs
```

Before activation require independent review of the final revision, live role isolation, expiry and revocation tests, receipt reconciliation, canary scans, the browser scenarios above, and compiled off/on comparisons on the target device and network classes. Verify private certificate identity, rate limiting, lost events, storage failure, device clock skew, an old tab surviving a deploy, and the emergency stop. Halt if disk use reaches 85%, if any protected data leaks, or if business performance misses its existing thresholds. A static route inventory proves no runtime coverage.
