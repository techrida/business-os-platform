// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured: { report?: (metric: { name: string; value: number; id: string }) => void } = {};
vi.mock('next/web-vitals', () => ({
  useReportWebVitals: (report: (metric: { name: string; value: number; id: string }) => void) => {
    captured.report = report;
  },
}));
vi.mock('next/navigation', () => ({ usePathname: () => '/quotations/new' }));

const { WebVitals } = await import('./web-vitals');

let root: Root;
let container: HTMLDivElement;
const sendBeacon = vi.fn<(url: string, data?: BodyInit | null) => boolean>(() => true);

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sendBeacon.mockClear();
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
  setVisibility('visible');
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(() => Promise.resolve(root.render(<WebVitals />)));
});

afterEach(async () => {
  await act(() => Promise.resolve(root.unmount()));
  container.remove();
});

describe('WebVitals', () => {
  it('five metrics make one request, sent when the page is hidden', async () => {
    const report = captured.report!;
    report({ name: 'TTFB', value: 80, id: 'v1-ttfb' });
    report({ name: 'FCP', value: 300, id: 'v1-fcp' });
    report({ name: 'LCP', value: 900, id: 'v1-lcp' });
    report({ name: 'CLS', value: 0.01, id: 'v1-cls' });
    report({ name: 'INP', value: 40, id: 'v1-inp' });
    report({ name: 'CLS', value: 0.05, id: 'v1-cls' });
    expect(sendBeacon).not.toHaveBeenCalled();

    setVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, blob] = sendBeacon.mock.calls[0]!;
    expect(url).toBe('/telemetry/vitals');
    const samples = JSON.parse(await (blob as Blob).text()) as { name: string; value: number }[];
    expect(samples).toHaveLength(5);
    expect(samples.find((s) => s.name === 'CLS')?.value).toBe(0.05);
  });
});
