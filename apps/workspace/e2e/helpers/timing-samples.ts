import type { Browser } from '@playwright/test';

/**
 * Each gated browser flow is timed by TIMING_PARTS spec files in e2e/timing/ (`<name>-<part>.spec.ts`), each recording
 * TIMING_SAMPLES successful samples on fresh records. The parts are separate files so the shard selector
 * (tools/qa-shards.mjs) spreads them over the shards. Together they give the release gate (.github/qa/flow-summary.mjs,
 * MIN_SAMPLES) its 60 samples per flow, so nearest-rank p95 ignores the slowest three and one noisy runner moment cannot
 * decide a flow.
 */
export const TIMING_PARTS = 3;
export const TIMING_SAMPLES = 20;

/** A prerequisite the timing spec cannot run without: a skipped timing spec would leave the gate with no samples. */
export function required(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set: run .github/qa/export-ids.sh after the QA fixtures.`);
  return value;
}

/** The fixtures a timing body uses. */
export type TimingArgs = { browser: Browser; baseURL: string | undefined };
