# QA flow timing

`timeAction(name, button, results, expectResult)` in `apps/workspace/e2e/helpers/flow-timing.ts` starts a monotonic clock after a trial click, clicks the final confirmation, and stops at the moment every `results` locator is first seen visible. It checks each locator with a single-shot `isVisible()` as soon as the previous check returns (about every 1–2 ms locally), because Playwright's own waits (`expect`, `waitFor`) back off to 500 ms between checks and stopped up to 500 ms late. The locators must be a new result: one already visible after the trial click fails the action. `expectResult` still asserts the outcome; if it passes but a locator was never seen visible, the action fails. Failed assertions propagate; a callback can return `false` for a failed attempt that the spec already retries (e.g. a proof still scanning).

Each attempt appends one `{ name, pageMs, ok, requestIds }` record to `.dev/qa-flow-timings.jsonl`. The IDs are opaque Caddy request IDs, not record IDs or customer data. Caddy exposes the same ID it forwards to Workspace; Workspace forwards it to its API calls. The helper collects responses for same-origin browser requests that started during the action window. Background jobs and input preparation are not timed.

From the repository root, after the fixture and spec runs finish:

```sh
node .github/qa/flow-backend.mjs .dev/qa-flow-timings.jsonl .dev/logs/api.log
node .github/qa/flow-summary.mjs .dev/qa-flow-timings.jsonl .dev/logs/api.log
```

The backend script emits the same rows with `backendMs` added. It joins the API's request-completion records by `req.id` and uses the API's `responseTime`, in milliseconds. A flow's backend time sums its matched action POSTs (not incidental page reads, previews, or background jobs). Unmatched samples have `backendMs: null`, not zero. This measures time spent in the API action requests, not server wall-clock time across parallel requests.

The summary computes nearest-rank p50, p95, and p99 from successful attempts and reports counts of failed attempts and successful attempts with no matching API request. It lists every flow including those with no samples. On release pull requests targeting main, `--gate` requires at least 20 successful page samples, each with matching backend requests, for every browser flow in `flow-limits.json`. Below 20, nearest-rank p95 is the slowest sample, so the gate grades such a flow “not enough samples (n of 20)” and fails instead of passing or failing it on its times. The timing specs in `apps/workspace/e2e/timing/` repeat each gated action 20 times on fresh records (`TIMING_SAMPLES` in `e2e/helpers/timing-samples.ts`); they sort after every other dev spec, so they run last on their shard's stack. Every pull request uploads its timing samples (the `qa-timings-*` artifacts) and prints the summary without `--gate`; only release pull requests are gated. Page p95 above 400 ms through 500 ms passes with the note “above the good line (400 ms): Kuu decides whether to optimise”. Above 500 ms fails, and above 1,000 ms is labelled poor. Backend p95 fails above the flow’s configured poor line.
