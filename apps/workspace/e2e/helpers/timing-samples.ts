/**
 * How many successful timed samples each timing spec (e2e/timing/) records per run. The release gate
 * (.github/qa/flow-summary.mjs, MIN_SAMPLES) refuses to judge a browser flow on fewer, because nearest-rank p95 is
 * the slowest sample below 20 and one noisy runner moment would decide it.
 */
export const TIMING_SAMPLES = 20;

/** A prerequisite the timing spec cannot run without: a skipped timing spec would leave the gate with no samples. */
export function required(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set: run .github/qa/export-ids.sh after the QA fixtures.`);
  return value;
}
