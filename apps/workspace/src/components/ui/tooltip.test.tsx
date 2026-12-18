// @vitest-environment jsdom
import { act, createRef, Suspense, type ReactElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm as mountRaw } from '@/test/form-interactions';

import { FieldLabel } from './field-label';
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

// Every tooltip goes through the local merge, so the ordinary path must behave as Radix's Slot does.
it('joins the child aria-describedby with the bubble id, child first', async () => {
  const { container } = await mountForm(
    <>
      <p id="own-hint">Saved as a draft</p>
      <Tooltip content="Export as PDF">
        <button type="button" aria-describedby="own-hint">
          Export
        </button>
      </Tooltip>
    </>,
  );
  const button = container.querySelector('button')!;
  expect(button.getAttribute('aria-describedby')).toBe('own-hint');
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  const ids = button.getAttribute('aria-describedby')!.split(' ');
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe('own-hint');
  expect(document.getElementById(ids[1]!)?.textContent).toContain('Export as PDF');
});

it("runs the child's handler before the trigger's, and a prevented default stops Radix's", async () => {
  const calls: string[] = [];
  const { container } = await mountForm(
    <Tooltip
      content="Export as PDF"
      onClick={() => {
        calls.push('trigger');
      }}
    >
      <button
        type="button"
        onClick={(event) => {
          calls.push('child');
          event.preventDefault();
        }}
      >
        Export
      </button>
    </Tooltip>,
  );
  const button = container.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()).not.toBeNull();
  await click(button);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(calls).toEqual(['child', 'trigger']);
  // Radix closes the bubble on click unless a handler before it prevented the default.
  expect(visible()?.textContent).toContain('Export as PDF');
});

it("closes on click when the child's handler does not prevent the default", async () => {
  const onClick = vi.fn();
  const { container } = await mountForm(
    <Tooltip content="Export as PDF">
      <button type="button" onClick={onClick}>
        Export
      </button>
    </Tooltip>,
  );
  const button = container.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()).not.toBeNull();
  await click(button);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(visible()).toBeNull();
});

it("gives the node to both the child's ref and the Tooltip's ref", async () => {
  const own = createRef<HTMLButtonElement>();
  const forwarded = createRef<HTMLButtonElement>();
  const { container } = await mountForm(
    <Tooltip content="Export as PDF" ref={forwarded}>
      <button type="button" ref={own}>
        Export
      </button>
    </Tooltip>,
  );
  const button = container.querySelector('button')!;
  expect(own.current).toBe(button);
  expect(forwarded.current).toBe(button);
});

it("passes Radix's data-state and an outer trigger's aria-expanded through to the child", async () => {
  const { container } = await mountForm(
    <Tooltip content="More actions" aria-expanded="false" aria-haspopup="menu">
      <button type="button">More</button>
    </Tooltip>,
  );
  const button = container.querySelector('button')!;
  expect(button.getAttribute('data-state')).toBe('closed');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.getAttribute('aria-haspopup')).toBe('menu');
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(button.getAttribute('data-state')).toMatch(/open/);
});

it('keeps the same label node when a field label becomes cut short', async () => {
  let resize: (() => void) | undefined;
  const RealObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      resize = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  let width = 0;
  const scrollWidth = vi
    .spyOn(HTMLElement.prototype, 'scrollWidth', 'get')
    .mockImplementation(() => width);
  try {
    const { container } = await mountForm(
      <FieldLabel id="amount-label" htmlFor="amount">
        The amount the customer withheld and did not send
      </FieldLabel>,
    );
    const before = container.querySelector('label')!;
    width = 500;
    await act(async () => {
      resize?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    const after = container.querySelector('label')!;
    expect(after).toBe(before);
    // The observer still measures the label on screen, so the full text shows on hover.
    await hover(after);
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(visible()?.textContent).toContain('The amount the customer withheld');
  } finally {
    scrollWidth.mockRestore();
    globalThis.ResizeObserver = RealObserver;
  }
});

/** Builds a resolved React 19 RSC Flight lazy element wrapper (`react.lazy` with thenable `_payload`). */
function rscLazyElement(element: ReactElement): ReactElement {
  const payload = Object.assign(Promise.resolve(element), {
    status: 'fulfilled',
    value: element,
  });
  return {
    $$typeof: Symbol.for('react.lazy'),
    _payload: payload,
    _init: () => element,
  } as unknown as ReactElement;
}

it('unwraps a React 19 RSC lazy element child instead of crashing on undefined children.props', async () => {
  const lazyTrigger = rscLazyElement(
    <button type="button" aria-disabled="true" aria-label="Lock Alice (unavailable)">
      Lock
    </button>,
  );
  await mountForm(
    <Suspense fallback={null}>
      <Tooltip content="You can’t change your own access">{lazyTrigger}</Tooltip>
    </Suspense>,
  );
  const button = document.querySelector('button')!;
  expect(button).not.toBeNull();
  expect(button.getAttribute('aria-label')).toBe('Lock Alice (unavailable)');
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('You can’t change your own access');
});

it('detects duplicate aria-label after unwrapping a React 19 RSC lazy element child', async () => {
  const lazyTrigger = rscLazyElement(
    <button type="button" aria-label="Invite again">
      Mail
    </button>,
  );
  await mountForm(
    <Suspense fallback={null}>
      <Tooltip content="Invite again">{lazyTrigger}</Tooltip>
    </Suspense>,
  );
  const button = document.querySelector('button')!;
  await pressKey('Tab');
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Invite again');
  expect(button.getAttribute('aria-describedby')).toBeNull();
});

it('does not crash when a non-element child arrives at runtime', async () => {
  const { container } = await mountForm(
    <Tooltip content="Hint">{undefined as unknown as ReactElement}</Tooltip>,
  );
  expect(container.innerHTML).toBe('');
});
