import { existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// Record payment on /payments/new moves to /payments/<id>. A loading.tsx on that path mounts a new Suspense boundary,
// so the skeleton shows first, and React holds the payment back until 300 ms after a fallback appears (its fallback
// throttle). With no boundary on the path, the router keeps the New page up until the payment is ready. The list
// skeleton sits in a route group, off that path; the New page keeps its own, since it is where the action starts.
const here = __dirname;

describe('payment loading boundaries', () => {
  it.each(['loading.tsx', '[id]/loading.tsx'])(
    'has no %s between New payment and the payment',
    (file) => {
      expect(existsSync(path.join(here, file))).toBe(false);
    },
  );

  it.each(['(list)/loading.tsx', 'new/loading.tsx'])('keeps the %s skeleton', (file) => {
    expect(existsSync(path.join(here, file))).toBe(true);
  });
});
