// @vitest-environment jsdom
import { act, createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm as mountRaw } from '@/test/form-interactions';

import { Tooltip, TooltipProvider } from './tooltip';

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.useFakeTimers();
});
async function mountForm(node: ReactNode) {
  const view = await mountRaw(node);
  views.push(view);
  return view;
}

let views: { unmount(): Promise<void> }[] = [];
afterEach(async () => {
  for (const view of views) await view.unmount();
  views = [];
  vi.useRealTimers();
});

const bubble = () => document.querySelector('[data-state][role="tooltip"], [role="tooltip"]');
const visible = () => document.body.querySelector<HTMLElement>('[data-side]');

async function hover(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** A key press on the page; Tab and the arrows mark the next focus as keyboard navigation. */
async function pressKey(key: string) {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
}

/** A mouse press somewhere on the page, as when a person clicks a dialog's close button. */
async function pressPointer() {
  await act(async () => {
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }),
    );
    await vi.advanceTimersByTimeAsync(0);
  });
}

it('opens on hover only after the delay', async () => {
  await mountForm(
    <TooltipProvider>
      <Tooltip content="Sorted by newest">
        <button type="button">Sort</button>
      </Tooltip>
    </TooltipProvider>,
  );
  const button = document.querySelector('button')!;
  await hover(button);
  expect(visible()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(350));
  expect(visible()?.textContent).toContain('Sorted by newest');
});

it('opens at once on keyboard focus, links the bubble with aria-describedby, closes on Escape', async () => {
  await mountForm(
    <Tooltip content="Export as PDF">
      <button type="button">Export</button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Export as PDF');
  const id = button.getAttribute('aria-describedby');
  expect(id).toBeTruthy();
  expect(document.getElementById(id!)?.textContent).toContain('Export as PDF');
  expect(bubble()).not.toBeNull();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()).toBeNull();
});

it('explains an aria-disabled trigger, which stays focusable', async () => {
  const onClick = vi.fn();
  await mountForm(
    <Tooltip content="Add a customer first">
      <button type="button" aria-disabled="true" onClick={onClick}>
        Create invoice
      </button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.activeElement).toBe(button);
  expect(visible()?.textContent).toContain('Add a customer first');
});

it('renders the child alone when there is no content', async () => {
  await mountForm(
    <Tooltip content="">
      <button type="button">Plain</button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(visible()).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBeNull();
});

it('opens at once when Tab moves focus to the trigger', async () => {
  await mountForm(
    <Tooltip content="Export as PDF">
      <button type="button">Export</button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Export as PDF');
});

it('does not open when focus comes back after a click elsewhere, as when a dialog closes', async () => {
  await mountForm(
    <Tooltip content="Export as PDF">
      <button type="button">Export</button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressPointer();
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(visible()).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBeNull();
});

it('does not open when focus comes back after Escape', async () => {
  await mountForm(
    <Tooltip content="Export as PDF">
      <button type="button">Export</button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Escape');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(visible()).toBeNull();
});

/** One press the way a touch screen sends it: pointerdown on the element, then click. */
async function tap(el: Element) {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    await vi.advanceTimersByTimeAsync(0);
  });
  await click(el);
}

it('a press opens a press-to-open tooltip and the next press closes it, for touch and mouse', async () => {
  await mountForm(
    <Tooltip content="One serial number per line." openOnPress>
      <button type="button" aria-label="About Serial numbers">
        i
      </button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await tap(button);
  expect(visible()?.textContent).toContain('One serial number per line.');
  await tap(button);
  expect(visible()).toBeNull();
});

it('a press outside closes a press-to-open tooltip', async () => {
  await mountForm(
    <Tooltip content="One serial number per line." openOnPress>
      <button type="button" aria-label="About Serial numbers">
        i
      </button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await tap(button);
  // The dismiss layer starts listening one tick after the bubble opens.
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(visible()?.textContent).toContain('One serial number per line.');
  await act(async () => {
    document.body.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }),
    );
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()).toBeNull();
});

it("a tooltip equal to the trigger's name opens but is not linked as its description", async () => {
  const { unmount } = await mountRaw(
    <Tooltip content="Remove a.pdf">
      <button type="button" aria-label="Remove a.pdf">
        x
      </button>
    </Tooltip>,
  );
  let button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Remove a.pdf');
  expect(button.getAttribute('aria-describedby')).toBeNull();
  await unmount();

  await mountForm(
    <Tooltip content="Export">
      <button type="button">Export</button>
    </Tooltip>,
  );
  button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Export');
  expect(button.getAttribute('aria-describedby')).toBeNull();
});

it("a tooltip equal to the trigger's name still opens on hover and on keyboard focus", async () => {
  const { unmount } = await mountRaw(
    <Tooltip content="Remove a.pdf">
      <button type="button" aria-label="Remove a.pdf">
        x
      </button>
    </Tooltip>,
  );
  await hover(document.querySelector('button')!);
  await act(() => vi.advanceTimersByTimeAsync(350));
  expect(visible()?.textContent).toContain('Remove a.pdf');
  await unmount();

  await mountForm(
    <Tooltip content="Remove a.pdf">
      <button type="button" aria-label="Remove a.pdf">
        x
      </button>
    </Tooltip>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Remove a.pdf');
});

it('a trigger whose tooltip equals its name keeps its own click handler and ref', async () => {
  const onClick = vi.fn();
  const ref = createRef<HTMLButtonElement>();
  const { container } = await mountForm(
    <Tooltip content="Remove a.pdf">
      <button type="button" aria-label="Remove a.pdf" onClick={onClick} ref={ref}>
        x
      </button>
    </Tooltip>,
  );
  const button = container.querySelector('button')!;
  expect(ref.current).toBe(button);
  await click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
});
