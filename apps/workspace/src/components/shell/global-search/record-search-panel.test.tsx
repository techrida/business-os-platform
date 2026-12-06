// @vitest-environment jsdom
// RecordSearchPanel (unit C06): searches only the given types and hands the picked hit back instead of navigating.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

import { click, fill } from '@/test/form-interactions';

import { RecordSearchPanel } from './record-search-panel';

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
const HIT = {
  type: 'quotation',
  id: '00000000-0000-4000-8000-000000000002',
  title: 'QT-2082/83-00001',
  subtitle: 'Acme Traders',
  status: 'sent',
  href: '/quotations/00000000-0000-4000-8000-000000000002',
};

let container: HTMLDivElement;
let root: Root | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
  fetchMock.mockReset();
  router.push.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root?.unmount()));
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('RecordSearchPanel', () => {
  it('picks a hit without navigating', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            q: 'QT-2082',
            groups: [
              {
                type: 'quotation',
                label: 'Quotations',
                listHref: '/quotations?q=QT-2082',
                hits: [HIT],
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const onPick = vi.fn();
    await act(() =>
      Promise.resolve(
        root?.render(
          <RecordSearchPanel types={['quotation']} label="Find a quotation" onPick={onPick} />,
        ),
      ),
    );
    await fill(container.querySelector('input[aria-label="Find a quotation"]'), 'QT-2082');
    await act(() => vi.advanceTimersByTimeAsync(200));

    const url = new URL(fetchMock.mock.calls[0]![0], 'http://localhost');
    expect(url.searchParams.get('types')).toBe('quotation');

    const link = [...container.querySelectorAll('a')].find((a) =>
      a.textContent?.includes(HIT.title),
    );
    await click(link ?? null);
    expect(onPick).toHaveBeenCalledWith(HIT);
    expect(router.push).not.toHaveBeenCalled();
  });
});
