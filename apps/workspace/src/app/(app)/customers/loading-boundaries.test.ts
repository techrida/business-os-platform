import { existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// A loading.tsx on the /customers/[id] path wraps the detail page in Suspense, so Next flushes HTTP 200 headers before
// page.tsx calls notFound() and a missing organization answers 200 instead of 404. The list skeleton sits in the
// (list) route group, off the detail path.
const here = __dirname;

describe('customer loading boundaries', () => {
  it.each(['loading.tsx', '[id]/loading.tsx', '[id]/edit/loading.tsx'])(
    'has no %s between the list and the detail routes',
    (file) => {
      expect(existsSync(path.join(here, file))).toBe(false);
    },
  );

  it.each(['(list)/loading.tsx', '(list)/page.tsx'])('keeps %s in the list route group', (file) => {
    expect(existsSync(path.join(here, file))).toBe(true);
  });
});
