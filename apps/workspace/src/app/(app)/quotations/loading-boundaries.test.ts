import { existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// Save draft on /quotations/new moves to /quotations/<id>/edit. A loading.tsx on that path mounts a new Suspense
// boundary, so the skeleton shows first, and React holds the editor back until 300 ms after a fallback appears
// (its fallback throttle). That cost 450-550 ms per save (SQ-1). With no boundary on the path, the router keeps the
// New page up until the editor is ready. The list and detail skeletons sit in route groups, off that path.
const here = __dirname;

describe('quotation loading boundaries', () => {
  it.each(['loading.tsx', '[id]/loading.tsx', '[id]/edit/loading.tsx'])(
    'has no %s between the New page and the editor',
    (file) => {
      expect(existsSync(path.join(here, file))).toBe(false);
    },
  );

  it.each(['(list)/loading.tsx', '[id]/(detail)/loading.tsx'])('keeps the %s skeleton', (file) => {
    expect(existsSync(path.join(here, file))).toBe(true);
  });
});
