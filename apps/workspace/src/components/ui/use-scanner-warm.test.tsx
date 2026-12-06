// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SCANNER_WARM_URL, __resetScannerWarmForTests, useScannerWarm } from './use-scanner-warm';

// src/test/vitest-setup.ts stubs this hook for every other test; this file tests the real one.
vi.unmock('@/components/ui/use-scanner-warm');

function Uploader() {
  useScannerWarm();
  return null;
}

async function mountAndUnmount() {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(() => Promise.resolve(root.render(<Uploader />)));
  await act(() => Promise.resolve(root.unmount()));
  container.remove();
}

let fetchMock: ReturnType<typeof vi.fn>;
let now = 1_000_000;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  __resetScannerWarmForTests();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useScannerWarm', () => {
  it('warms on mount, once a minute per tab', async () => {
    await mountAndUnmount();
    now += 10_000;
    await mountAndUnmount();
    now += 51_000; // 61 s after the first warm-up
    await mountAndUnmount();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      expect(call).toEqual([SCANNER_WARM_URL, { method: 'POST', cache: 'no-store' }]);
    }
  });
});
