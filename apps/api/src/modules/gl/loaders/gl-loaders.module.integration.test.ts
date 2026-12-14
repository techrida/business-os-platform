import { AS_BUILT_POSTING_EVENT_TYPES } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AS_BUILT_TIE_OUT_LABELS } from './as-built-tie-outs';
import { createLoaderHarness, type LoaderHarness } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

describe('GlLoadersModule wiring', () => {
  it('W1 the module registers loaders for the ten as-built events and tie-outs T2 to T8', () => {
    for (const eventType of AS_BUILT_POSTING_EVENT_TYPES) {
      expect(h.loaders.loaderFor(eventType)).toBeDefined();
    }
    const checks = h.tieOutRegistry.checks();
    expect(checks.map((c) => c.key)).toEqual(['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8']);
    expect(checks.map((c) => c.label)).toEqual([
      AS_BUILT_TIE_OUT_LABELS.T2,
      AS_BUILT_TIE_OUT_LABELS.T3,
      AS_BUILT_TIE_OUT_LABELS.T4,
      AS_BUILT_TIE_OUT_LABELS.T5,
      AS_BUILT_TIE_OUT_LABELS.T6,
      AS_BUILT_TIE_OUT_LABELS.T7,
      AS_BUILT_TIE_OUT_LABELS.T8,
    ]);
  });
});
