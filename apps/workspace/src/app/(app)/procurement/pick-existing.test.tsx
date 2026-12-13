// @vitest-environment jsdom
// The pick-existing field (UIP-FORM-009): one live-search box, no Search button, the id posts under the field name.
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Field } from '@/components/ui/field';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { click, fill, mountForm, settle } from '@/test/form-interactions';

import {
  PickExisting,
  SEARCHING_TEXT,
  SEARCH_FAILED_TEXT,
  type PickSearcher,
} from './pick-existing';

import { listedOptions, pickBox, pickByTyping } from './pick-existing.test-helpers';

const OPTIONS: ComboboxOption[] = [
  { id: 'v1', label: 'Himal Traders', description: 'PAN 111111111' },
  { id: 'v2', label: 'Everest Supplies', description: 'PAN 222222222' },
];

const KARNALI: ComboboxOption = {
  id: 'v9',
  label: 'Karnali Metals',
  description: 'PAN 999999999',
};
const EASTERN: ComboboxOption = {
  id: 'v8',
  label: 'Eastern Hardware',
  description: 'PAN 888888888',
};

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

function Host({ search, initial = '' }: { search?: PickSearcher; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <form>
      <Field label="Vendor">
        {(control) => (
          <PickExisting
            control={control}
            name="vendorId"
            options={OPTIONS}
            value={value}
            onChange={setValue}
            noMatchText="No vendor matches."
            search={search}
            searchDelayMs={0}
          />
        )}
      </Field>
    </form>
  );
}

const posted = (container: HTMLElement) =>
  new FormData(container.querySelector('form')!).get('vendorId');

describe('PickExisting', () => {
  it('filters the loaded list while typing, shows what matched, has no Search button and posts the id', async () => {
    mounted = await mountForm(<Host />);
    const { container } = mounted;
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull(); // the search icon inside the box
    await fill(pickBox(container, 'vendorId'), '2222');
    // The tax id is matched and shown beside the name; no Create row, a pick-existing field.
    expect(listedOptions()).toEqual(['Everest SuppliesPAN 222222222']);
    await fill(pickBox(container, 'vendorId'), 'nobody');
    expect(document.body.textContent).toContain('No vendor matches.');
    expect(listedOptions()).toEqual([]);
    await pickByTyping(container, 'vendorId', 'himal', 'Himal Traders');
    expect(posted(container)).toBe('v1');
  });

  it('asks the server for the typed words when the list is only the first page, and posts the id it returns', async () => {
    const far: ComboboxOption = { id: 'v9', label: 'Karnali Metals', description: 'PAN 999999999' };
    const search = vi.fn<PickSearcher>().mockResolvedValue([far]);
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'karnali');
    await settle();
    expect(search).toHaveBeenCalledWith('karnali', expect.anything());
    expect(listedOptions()).toEqual(['Karnali MetalsPAN 999999999']);
    await pickByTyping(container, 'vendorId', 'karnali', 'Karnali Metals');
    expect(posted(container)).toBe('v9');
    expect(pickBox(container, 'vendorId').value).toBe('Karnali Metals');
    // Editing the text after a pick unlinks the vendor.
    await fill(pickBox(container, 'vendorId'), 'Karnali Metal');
    expect(posted(container)).toBe('');
  });

  it('does not ask the server for one letter: the loaded list is narrowed here', async () => {
    const search = vi.fn<PickSearcher>().mockResolvedValue([]);
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'h');
    await settle();
    expect(search).not.toHaveBeenCalled();
    expect(listedOptions()).toEqual(['Himal TradersPAN 111111111']);
    // Two letters is enough for the server.
    await fill(pickBox(container, 'vendorId'), 'hi');
    await settle();
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith('hi', expect.anything());
  });

  it('says the search did not load, not that no vendor matches, when the server refuses; the next good answer clears it', async () => {
    const far: ComboboxOption = { id: 'v9', label: 'Karnali Metals', description: 'PAN 999999999' };
    const search = vi
      .fn<PickSearcher>()
      .mockRejectedValueOnce(new Error('502'))
      .mockResolvedValue([far]);
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'karnali');
    await settle();
    expect(listedOptions()).toEqual([]);
    expect(document.body.textContent).toContain(SEARCH_FAILED_TEXT);
    expect(document.body.textContent).not.toContain('No vendor matches.');
    await fill(pickBox(container, 'vendorId'), 'karnal');
    await settle();
    expect(listedOptions()).toEqual(['Karnali MetalsPAN 999999999']);
    expect(document.body.textContent).not.toContain(SEARCH_FAILED_TEXT);
  });

  it('asks again, and says the search is on its way, when returning to words whose search was refused', async () => {
    const pending: { resolve?: (items: ComboboxOption[]) => void } = {};
    let lap = 0;
    const search = vi.fn<PickSearcher>((q) => {
      if (q === 'lap' && lap++ === 0) return Promise.reject(new Error('502'));
      return new Promise<ComboboxOption[]>((resolve) => {
        pending.resolve = resolve;
      });
    });
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'lap');
    await settle();
    expect(document.body.textContent).toContain(SEARCH_FAILED_TEXT);

    await fill(pickBox(container, 'vendorId'), 'cable');
    await settle();
    await fill(pickBox(container, 'vendorId'), 'lap');
    await settle();
    expect(search.mock.calls.filter(([q]) => q === 'lap')).toHaveLength(2);
    // The first lap search was refused; this second one has not answered, so say Searching, not the old error.
    expect(document.body.textContent).toContain(SEARCHING_TEXT);
    expect(document.body.textContent).not.toContain(SEARCH_FAILED_TEXT);

    await act(async () => {
      pending.resolve?.([KARNALI]);
      await Promise.resolve();
    });
    await settle();
    expect(listedOptions()).toEqual(['Karnali MetalsPAN 999999999']);
    expect(document.body.textContent).not.toContain(SEARCHING_TEXT);
  });

  it('asks again, and says the search is on its way, when returning to words that matched nothing', async () => {
    const pending: { resolve?: (items: ComboboxOption[]) => void } = {};
    let lap = 0;
    const search = vi.fn<PickSearcher>((q) => {
      if (q === 'lap' && lap++ === 0) return Promise.resolve([]);
      return new Promise<ComboboxOption[]>((resolve) => {
        pending.resolve = resolve;
      });
    });
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'lap');
    await settle();
    expect(document.body.textContent).toContain('No vendor matches.');

    await fill(pickBox(container, 'vendorId'), 'cable');
    await settle();
    await fill(pickBox(container, 'vendorId'), 'lap');
    await settle();
    expect(search.mock.calls.filter(([q]) => q === 'lap')).toHaveLength(2);
    // Its first search matched nothing, but this second one has not answered: that is not a no-match.
    expect(document.body.textContent).toContain(SEARCHING_TEXT);
    expect(document.body.textContent).not.toContain('No vendor matches.');

    await act(async () => {
      pending.resolve?.([KARNALI]);
      await Promise.resolve();
    });
    await settle();
    expect(listedOptions()).toEqual(['Karnali MetalsPAN 999999999']);
    expect(document.body.textContent).not.toContain(SEARCHING_TEXT);
  });

  it('shows a chosen label instead of searching it: neither a pick nor an already-chosen value asks the server', async () => {
    const search = vi.fn<PickSearcher>().mockResolvedValue([KARNALI]);
    mounted = await mountForm(<Host search={search} initial="v1" />);
    const { container } = mounted;
    // A value set before the box was shown (an edit form) is a label to display, not words to search.
    expect(pickBox(container, 'vendorId').value).toBe('Himal Traders');
    await settle();
    expect(search).not.toHaveBeenCalled();

    await pickByTyping(container, 'vendorId', 'karnali', 'Karnali Metals');
    await settle();
    // The chosen name is shown in the box, but only the words typed before it are a search.
    expect(pickBox(container, 'vendorId').value).toBe('Karnali Metals');
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith('karnali', expect.anything());
  });

  it('a local choice before the pause ends the search: the words typed for it are never sent', async () => {
    // The pause is scheduled but has not run: a 0 ms timer still waits for a task, and choosing comes first.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const search = vi.fn<PickSearcher>().mockResolvedValue([KARNALI]);
      mounted = await mountForm(<Host search={search} />);
      const { container } = mounted;
      await pickByTyping(container, 'vendorId', 'himal', 'Himal Traders');
      expect(posted(container)).toBe('v1');
      expect(pickBox(container, 'vendorId').value).toBe('Himal Traders');
      // The paused search would run now; the committed choice ended it instead.
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(search).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a server answer in flight is cancelled by a committed choice and never replaces the chosen name', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending: { resolve?: (items: ComboboxOption[]) => void } = {};
      const signals: AbortSignal[] = [];
      const search = vi.fn<PickSearcher>((_q, signal) => {
        signals.push(signal);
        return new Promise<ComboboxOption[]>((resolve) => {
          pending.resolve = resolve;
        });
      });
      mounted = await mountForm(<Host search={search} />);
      const { container } = mounted;
      await fill(pickBox(container, 'vendorId'), 'himal');
      // The pause runs: the request is in flight while the loaded list still offers Himal Traders.
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(search).toHaveBeenCalledWith('himal', expect.anything());
      const himal = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
        (el.textContent ?? '').trim().startsWith('Himal Traders'),
      );
      if (himal === undefined) throw new Error('No Himal Traders option to pick');
      await click(himal);
      expect(posted(container)).toBe('v1');
      expect(pickBox(container, 'vendorId').value).toBe('Himal Traders');
      // The committed choice aborts the request; its late answer must not touch the box.
      expect(signals[0]?.aborted).toBe(true);
      await act(async () => {
        pending.resolve?.([KARNALI]);
        await Promise.resolve();
      });
      expect(pickBox(container, 'vendorId').value).toBe('Himal Traders');
      expect(posted(container)).toBe('v1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the search is on its way instead of no match while the answer has not arrived', async () => {
    let answer: ((items: ComboboxOption[]) => void) | undefined;
    const search = vi.fn<PickSearcher>(
      () =>
        new Promise<ComboboxOption[]>((resolve) => {
          answer = resolve;
        }),
    );
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'karnali');
    await settle();
    expect(search).toHaveBeenCalledTimes(1);
    // The loaded list has no Karnali, but the server has not answered yet: that is not a no-match.
    expect(document.body.textContent).toContain(SEARCHING_TEXT);
    expect(document.body.textContent).not.toContain('No vendor matches.');

    await act(async () => {
      answer?.([KARNALI]);
      await Promise.resolve();
    });
    await settle();
    expect(listedOptions()).toEqual(['Karnali MetalsPAN 999999999']);
    expect(document.body.textContent).not.toContain(SEARCHING_TEXT);
  });

  it('a slow answer for older words never replaces the answer for newer words', async () => {
    const answers = new Map<string, (items: ComboboxOption[]) => void>();
    const search = vi.fn<PickSearcher>(
      (q) =>
        new Promise<ComboboxOption[]>((resolve) => {
          answers.set(q, resolve);
        }),
    );
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    await fill(pickBox(container, 'vendorId'), 'karnali');
    await settle();
    await fill(pickBox(container, 'vendorId'), 'eastern');
    await settle();
    expect(search.mock.calls.map(([q]) => q)).toEqual(['karnali', 'eastern']);

    await act(async () => {
      answers.get('eastern')?.([EASTERN]);
      await Promise.resolve();
    });
    await settle();
    expect(listedOptions()).toEqual(['Eastern HardwarePAN 888888888']);
    // The older request answers late; the words in the box are not its own, so it must not take over.
    await act(async () => {
      answers.get('karnali')?.([KARNALI]);
      await Promise.resolve();
    });
    await settle();
    expect(listedOptions()).toEqual(['Eastern HardwarePAN 888888888']);
  });

  it('keeps the keyboard path: the first local match is highlighted and Enter picks it', async () => {
    const search = vi.fn<PickSearcher>().mockResolvedValue([]);
    mounted = await mountForm(<Host search={search} />);
    const { container } = mounted;
    const box = pickBox(container, 'vendorId');
    await fill(box, 'h');
    await act(() =>
      Promise.resolve(
        box.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
        ),
      ),
    );
    expect(posted(container)).toBe('v1');
    expect(box.value).toBe('Himal Traders');
    expect(search).not.toHaveBeenCalled();
  });
});
