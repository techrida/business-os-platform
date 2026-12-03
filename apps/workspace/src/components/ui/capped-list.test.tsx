// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { CappedList } from './capped-list';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const rows = (count: number) => Array.from({ length: count }, (_, i) => `Row ${i + 1}`);

const cells = (root: ParentNode) =>
  Array.from(root.querySelectorAll('td')).map((td) => td.textContent);
const viewAll = () =>
  Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.startsWith('View all'),
  ) ?? null;

/** The caller renders its own markup (here a table) for the slice it is given. */
async function mount(count: number, limit = 3) {
  mounted = await mountForm(
    <CappedList items={rows(count)} limit={limit} title="Contacts">
      {(shown) => (
        <table>
          <tbody>
            {shown.map((row) => (
              <tr key={row}>
                <td>{row}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </CappedList>,
  );
  return mounted.container;
}

describe('CappedList', () => {
  it('renders the first items the caller’s way and every item in a dialog from View all', async () => {
    const card = await mount(5);
    expect(cells(card)).toEqual(['Row 1', 'Row 2', 'Row 3']);
    expect(viewAll()?.textContent).toBe('View all (5)');

    await click(viewAll());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Contacts');
    expect(cells(dialog as Element)).toEqual(['Row 1', 'Row 2', 'Row 3', 'Row 4', 'Row 5']);
    // The dialog's only action is Close, in its fixed footer (UIP-DLG-001).
    expect(
      Array.from(dialog?.querySelectorAll('footer button') ?? []).map((b) => b.textContent),
    ).toEqual(['Close']);
  });

  it('offers no View all when every item fits', async () => {
    const card = await mount(3);
    expect(cells(card)).toEqual(['Row 1', 'Row 2', 'Row 3']);
    expect(viewAll()).toBeNull();
  });

  it('offers View all one item past the limit', async () => {
    const card = await mount(4);
    expect(cells(card)).toHaveLength(3);
    expect(viewAll()?.textContent).toBe('View all (4)');
  });

  it('leaves an empty list to the caller, who may show its own empty text', async () => {
    mounted = await mountForm(
      <CappedList items={[]} limit={3} title="History">
        {(shown) => (shown.length === 0 ? <p>Nothing logged yet.</p> : null)}
      </CappedList>,
    );
    expect(mounted.container.textContent).toBe('Nothing logged yet.');
    expect(viewAll()).toBeNull();
  });
});
