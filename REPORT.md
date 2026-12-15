# S09: Portal real payment status

## Result

API and Portal implementation is present on branch `kuu/p7-s09-portal-payment-status`. The E1 flow uses the valid payment-request actor order chosen by the orchestrator. Unit tests, formatting, changed-file ESLint, and the three touched-package typechecks pass. Per P4's ruling, E1 browser QA is deferred to checkpoint CI or dedicated QA. The named local Playwright run was attempted and stopped at its required environment precondition before launching a browser.

## Acceptance clauses

- Contract fields, status mapping, confirmed payout reads, tenant scoping, switch-off suppression, and Portal display behavior are covered by the S09 unit and integration tests.
- E1 spec covers creating and approving a bill, submitting a payment request, recording and confirming a payout, then checking vendor visibility with the setting enabled and disabled. P4 defers browser execution to checkpoint CI or dedicated QA. The local attempt failed before browser launch because `PORTAL_E2E_BASE_URL` is unset. `PORTAL_E2E_VENDOR_STATE` and `BOS_E2E_P4_EXIT_WORKSPACE_URL` are also unset; the worktree has no `.dev` state and `portal.localhost:443` has no listener.

## Checks run

- `pnpm --filter @bos/contracts exec vitest run src/p4-contracts.test.ts`: 85 passed.
- `pnpm --filter @bos/api exec vitest run` on the three S09 portal files: 35 passed.
- `pnpm --filter @bos/portal exec vitest run src/components/vendor/vendor-views.test.tsx`: 22 passed.
- Full `pnpm format:check` passed; final Prettier check on all changed source files passed.
- Changed-file ESLint with `--max-warnings 0` passed.
- Typecheck passed for `@bos/contracts`, `@bos/api`, and `@bos/portal`.
- Playwright `--list` found exactly one E1 test. The named Playwright run exited 1 at `vendor-bill-paid.spec.ts:101` with `PORTAL_E2E_BASE_URL` undefined, before browser launch; no browser workflow assertions ran. Per P4, the browser flow is deferred to checkpoint CI or dedicated QA.
- The R-97 guard was run on KuuPC and failed before examining routes: it found `routes === 0` at `get-transactions.test.ts:198`. This is not reported as a pass. I separately confirmed that S09's `PayoutReadService.listForBill` ends its `withTx` call with `READ_ONLY`; this is the local R-97 evidence. The guard file remains unchanged, and hosted Linux unit check is expected to run the guard.
- After the P4 ruling, PR #381 was marked ready on head `9a28ee5d51558a84e6a5ee804340b0618c71ba31`; its hosted `unit check` started and was pending when this report was updated.

## Evidence

- Contract: `packages/contracts/src/portal-vendor.ts`, `packages/contracts/src/p4-contracts.test.ts`.
- API: `apps/api/src/modules/portal-vendor/portal-vendor.views.ts`, `portal-vendor.service.ts`, and the related S09 tests.
- Portal: `apps/portal/src/components/vendor/bill-view.tsx` and `apps/portal/e2e/p7/supply/vendor-bill-paid.spec.ts`.

## Shared-file changes

No shared files outside S09 scope were changed.

## Manual step fragment

None.

## Deviations from spec

- The brief's setting source `apps/api/src/platform/settings/settings.ts` is stale and absent. The existing key and default are in `packages/contracts/src/settings.ts`; neither settings file was edited.
- S09 §11 says Finance requests payment and Finance2 approves, after Finance2 approved the bill. The payment-request `separatedUsers` rule excludes the requester, bill enterer, and bill approvers, leaving no eligible seeded Finance approver for that sequence. Per the orchestrator ruling, the bill approvals remain Accountant and Finance2; Finance2 creates/submits the payment request and Finance approves it, matching F11's valid flow. The rule was not weakened.

## Questions for lead

The payment-request actor conflict was resolved by the orchestrator. P4 defers E1 browser QA to checkpoint CI or dedicated QA. The KuuPC R-97 route-discovery issue remains reported separately; hosted Linux unit check is expected to evaluate the guard.
