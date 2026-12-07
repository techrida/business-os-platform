// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

import { SerialPicker } from './serial-picker';

const ITEM = '11111111-1111-4111-8111-111111111111';
const fetchMock = vi.fn();
let unmount: (() => Promise<void>) | undefined;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
});

function Harness() {
  const [value, setValue] = useState<string[]>([]);
  return (
    <SerialPicker
      name="serialNos"
      itemId={ITEM}
      locationId="loc-1"
      count={2}
      value={value}
      onChange={setValue}
    />
  );
}

const boxes = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLButtonElement>('[role="checkbox"]'),
];

describe('chooses up to the count and posts the numbers', () => {
  it('chooses up to the count and posts the numbers', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        serials: [
          { id: 's1', serialNo: 'SN-1' },
          { id: 's2', serialNo: 'SN-2' },
          { id: 's3', serialNo: 'SN-3' },
        ],
      }),
    );
    const mounted = await mountForm(<Harness />);
    unmount = mounted.unmount;
    const { container } = mounted;
    await settle();
    expect(fetchMock).toHaveBeenCalledWith(
      `/inventory/serial-search?itemId=${ITEM}&locationId=loc-1`,
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(boxes(container)).toHaveLength(3);

    await click(boxes(container)[0]!);
    await click(boxes(container)[1]!);
    const third = boxes(container)[2]!;
    expect(third.getAttribute('aria-disabled')).toBe('true');
    await click(third);
    expect(third.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      third.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toContain(
      'You have chosen 2.',
    );
    expect(
      [
        ...container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="serialNos"]'),
      ].map((input) => input.value),
    ).toEqual(['SN-1', 'SN-2']);
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('2 of 2 chosen');

    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '3');
    await act(() => {
      search.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    expect(container.querySelector('fieldset')?.textContent).toContain('SN-3');
    expect(boxes(container)).toHaveLength(1);
  });

  it('does not offer units from the previous location while loading a new one', async () => {
    let finish!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(Response.json({ serials: [{ id: 's1', serialNo: 'SN-OLD' }] }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => (finish = resolve)));
    function ChangingPlace() {
      const [locationId, setLocationId] = useState('loc-1');
      return (
        <>
          <button type="button" onClick={() => setLocationId('loc-2')}>
            Change location
          </button>
          <SerialPicker
            name="serialNos"
            itemId={ITEM}
            locationId={locationId}
            count={2}
            value={[]}
            onChange={vi.fn()}
          />
        </>
      );
    }
    const mounted = await mountForm(<ChangingPlace />);
    unmount = mounted.unmount;
    await settle();
    expect(mounted.container.textContent).toContain('SN-OLD');
    await click(mounted.container.querySelector('button'));
    expect(mounted.container.textContent).toContain('Loading serial numbers');
    expect(boxes(mounted.container)).toHaveLength(0);
    await act(() => {
      finish(Response.json({ serials: [{ id: 's2', serialNo: 'SN-NEW' }] }));
      return Promise.resolve();
    });
    await settle();
    expect(mounted.container.textContent).toContain('SN-NEW');
    expect(mounted.container.textContent).not.toContain('SN-OLD');
  });

  it('says when the numbers could not be loaded', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const mounted = await mountForm(<Harness />);
    unmount = mounted.unmount;
    await settle();
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toBe(
      'Serial numbers could not be loaded.',
    );
  });
});
