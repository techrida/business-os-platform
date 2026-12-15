# F22 Report

## Result

Implemented FX rate correction with approval, period-end revaluation, posting and reversal, and the `revaluation_posted` close check. The existing PR #371 targets `kuu/p7-train`; this branch is not merged or deployed.

## Acceptance clauses

- **AC-1 and AC-2:** correction requests use a separate approval, create a new rate revision only after approval, and keep saved document snapshots unchanged. Covered by the rate-correction integration suite.
- **AC-3 and AC-5:** the revaluation posts NPR differences on the cutoff, creates the linked reversal on the next period's first day, and leaves the original open item unchanged. Covered by the revaluation integration suite.
- **AC-4:** pegged INR arithmetic rounds to zero difference in the pure rules suite.
- **AC-6:** correction and posting paths are implemented. The foreign-bank integration path and browser acceptance remain unverified locally.
- **AC-7:** submit refuses live books without an `fx` adviser sign-off; the submission branch is implemented but has no dedicated integration case in this change.
- **AC-8:** the module registers `revaluation_posted`; the close-check blocker and pass paths are covered. Nest-module registration itself is not separately tested.

## Checks run

- The hosted `unit check` failed on head `e7d4582ef5ce865688e896a6e00a89fc6531a8f8` only in `src/lib/registry/finance.test.ts`: F22 correctly marks `finance.close.revaluation` as ready, but the F00 shipped-unit set omitted that row. The focused test reproduced the failure before the correction (1 failed, 1 passed); after adding F22 to the shipped set, it passed (2/2). The hosted run on the prior pushed merge head `ae403cb17ae12bbccffd8cdd8550f77a2a83d5d2` passed. The train-sync head `9288ea4a69ffad0aea5709ff6114d27e7e918331` also passed its hosted `unit check` (1 success, 0 pending, 0 failed). Any later report-only commit must pass its own exact-head check before wave eligibility.
- `pnpm format:check` passed.
- Changed-file ESLint passed with `--max-warnings 0`.
- Root `pnpm typecheck` passed across 13 workspace projects. Separate `pnpm --filter @bos/api typecheck` and `pnpm --filter @bos/workspace typecheck` also passed.
- Focused F22 API and workflow-parity tests passed: 33 tests across 4 files.
- Focused F22 workspace tests passed: 16 tests across 6 files.
- The exact DB package command `pnpm --filter @bos/db test` passed on this final source diff with `DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine` scoped to that process: 185 files and 1,879 tests passed in 141.35 seconds in this KuuPC run. The Orchestrator thread separately records successful runs of 215.73 and 292.32 seconds; both are retained as separate passes, with 215.73 seconds being its latest thread-recorded rerun. Earlier attempts failed before tests because Testcontainers selected the wrong pipe or the daemon was not yet available. PID 16472 was absent and Docker responded, so no Docker process recovery was needed; no Docker data or volumes were pruned, reset or deleted.
- An unintended unfiltered API package run (`pnpm --filter @bos/api test -- ...`) was non-green: 4 files failed, with 7 failures, 11,194 passes and 1 skipped among 11,202 tests. Failures were in `get-transactions.test.ts` (1 route-discovery assertion), `clamd.client.test.ts` (2 size-limit reply assertions), `documents.generated.integration.test.ts` (1 temporary staging-file error), and `documents.integration.test.ts` (3 upload/scanner assertions). These files are outside F22; the correctly filtered F22 API run passed separately.
- `node tools/pin-migrations.mjs --check` and `node tools/check-migration-blocks.mjs --unit f22 --base origin/kuu/p7-train` passed. `node --test tools/release/manual-steps.test.mjs` passed 4/4 tests, and `git diff --check` passed.
- Browser test B1 was not run: `.env` and `apps/workspace/.env.local` were absent at the precheck and `docker ps` showed no project stack. The E2E spec is present, but no local browser acceptance or screenshots were produced.

## Evidence

- `apps/api/src/modules/fx/fx-rate-corrections.integration.test.ts` covers approved revision replacement, rejection and reuse, current-rate uniqueness, preserved document snapshots, tenant-scoped listing and grant refusal.
- `apps/api/src/modules/fx/fx-revaluations.integration.test.ts` covers frozen per-side NPR consumption, exact parent reversal, pre-cutoff refusal, exclusion of 1,001 later rows before the cap, posting/reversal dates, unchanged source item and close-check results.
- `apps/api/src/modules/fx/fx-revaluation.test.ts` covers FX arithmetic, pegged currency and component mapping.
- Workspace tests cover the correction dialog, currency settings, revaluation list/detail pages and FX API client.

## Shared-file changes

- Added the F22 cross-tenant route builder and workflow-seed parity coverage.
- Updated the currencies settings surface and finance registry, plus the workspace API client, revaluation pages, loading states and tests.
- Added the F22 E2E spec and its finance timing entry; the E2E itself remains unrun locally.
- Updated migration pins and corrected the `.js` extension in the F22 migration test import so the NodeNext root typecheck can resolve it.

## Manual step fragment

Added `tools/release/manual-steps/p7/f22.md`. It begins `destructive migration: no`; migrations 0620 and 0621 add schema only, and 0622 publishes the two workflows. A live-book revaluation requires an `fx` adviser sign-off before submission.

## Deviations from the spec

- The brief's `openBefore` replay does not match the current F07 implementation. Per the approved F22-only ruling, foreign open amount is calculated from allocation amounts through the cutoff; NPR is derived from exact per-side frozen event/journal consumption or F07's safe legacy resolution. Reversals are the verified parent's exact inverse. Post-period rows are excluded before the 1,000-row cap. Any unproven pre-cutoff take refuses the revaluation explicitly. F07 was not changed.
- The Linux report path in the brief is not present on KuuPC, so this report is at the repository root.
- Browser acceptance screenshots remain pending because the local application environment is unavailable.

## Questions for the lead

None. The allocation-history correction is covered by the binding F22 ruling.

## Train sync follow-up

- Merged `origin/kuu/p7-train` at `32ad66610f66548fba61f0625dc0f20d31caf3ad` into the F22 branch with a normal merge. No rebase or force-push was used.
- Resolved both shared-file conflicts by preserving both sides: `finance.json` keeps the F22 revaluation timing and the train credit-note timing; `finance.test.ts` marks the F09 journal/trial-balance entries and the F22 revaluation tab shipped. The migration pin and journal files auto-merged with F22 migrations 0620-0622 and train migrations 0565, 0566, 0580 and 0780 intact.
- On the merged tree, `node tools/pin-migrations.mjs --check` and `node tools/check-migration-blocks.mjs --unit f22 --base origin/kuu/p7-train` passed. The focused F22 API suite passed 21 tests across 4 files; the workspace suite passed 20 tests across 8 files; the F22 DB schema/workflow migration tests passed 6 tests across 2 files; the Finance workflow/parity tests passed 17 tests across 2 files; and manual-step validation passed 4/4.
- The merged tree passed `pnpm format:check`, changed-file ESLint with `--max-warnings 0`, and root `pnpm typecheck` across 13 projects. The isolated `@bos/people-rules` typecheck also passed. `git diff --check` passed.
- The full `@bos/db` suite was not rerun after syncing train; its last full pass is recorded above. At this stage the exact merge-head hosted `unit check` and `merge-check` were pending; see the latest reconciliation below.

## Latest train reconciliation

- Fetched `origin/kuu/p7-train` at `e381622b2422daf943ccb05f186aed24bc7aaa2a`. Merge commit `7e755a9897e6bb82751ed14190b25a3ef65dc8b4` has that train tip as its second parent; the train tip is an ancestor and the branch is 22 commits ahead, 0 behind. The earlier normal merge `4304dd93fda5cb55a8b3fe81cafee403ba055776` includes train `5808ea271f1dc7f71495f3fa2f19a530ae0e034e`. No rebase or force-push was used.
- Resolved `packages/contracts/src/approval-facts.ts` by retaining F22 `fx_rate_correction` and `fx_revaluation` facts alongside train's `travel_advance` fact. Resolved `tools/seed-zitadel/src/db-seed.test.ts` to expect all 34 seeded workflow definitions, matching the merged seed source. Migration pins and the Drizzle journal retain both F22 and train migrations; `node tools/pin-migrations.mjs --check` and `node tools/check-migration-blocks.mjs --unit f22 --base origin/kuu/p7-train` passed on this tree.
- Focused merged-tree tests passed: F22 API 21/21 across 4 files (103.91s); F22 workspace 20/20 across 8 files (79.64s); F22 DB schema/workflow migrations 6/6 across 2 files (66.67s); seed workflow/parity/seed test 112/112 across 3 files (90.24s); approval facts 32/32 in 1 file (1.43s).
- On the merged tree, `pnpm typecheck` exited 0 for all 14 workspace projects with a typecheck script, `pnpm format:check` passed, changed-file ESLint on the three shared resolution files passed with `--max-warnings 0`, manual-step validation passed 4/4, and `git diff --check` passed. `REPORT.md` formatting is checked after this update.
- Docker Desktop was stopped at precheck, so it was started manually for the focused DB tests. The test process used `DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine`; `desktop-linux` responded as Docker Desktop 29.8.2. Startup settings and Docker data were not changed.
- The full `pnpm --filter @bos/db test` was not rerun; its prior successful results are recorded above. Browser B1 remains unrun because local app credentials and stack are unavailable. The Windows checkout has no `merge-check` script. The orchestration host ran `merge-check 371` on pushed head `9288ea4a69ffad0aea5709ff6114d27e7e918331`; it exited 0 with `clean (base kuu/p7-train)`. That same head's hosted unit check passed. This report refresh is documentation-only; its new pushed head must pass its own exact-head unit check and merge-check before wave eligibility. PR #371 remains unmerged.
