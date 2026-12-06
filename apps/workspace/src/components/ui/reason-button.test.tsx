// @vitest-environment jsdom
import { act, createRef, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm as mountRaw } from '@/test/form-interactions';

import { Button } from './button';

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

const visible = () => document.body.querySelector<HTMLElement>('[data-side]');

it('a button with a reason is focusable and aria-disabled, never natively disabled', async () => {
  await mountForm(
    <Button disabledReason="Add a customer first" disabled>
      Create invoice
    </Button>,
  );
  const button = document.querySelector('button')!;
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(button.hasAttribute('disabled')).toBe(false);
  await act(async () => {
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(document.activeElement).toBe(button);
});

it('shows the reason when the keyboard moves focus to it', async () => {
  await mountForm(
    <Button disabledReason="Add a customer first" disabled>
      Create invoice
    </Button>,
  );
  const button = document.querySelector('button')!;
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Add a customer first');
  const id = button.getAttribute('aria-describedby');
  expect(id).toBeTruthy();
  expect(document.getElementById(id!)?.textContent).toContain('Add a customer first');
});

it('does not run its onClick', async () => {
  const onClick = vi.fn();
  await mountForm(
    <Button disabledReason="Not now" onClick={onClick}>
      Go
    </Button>,
  );
  await click(document.querySelector('button'));
  expect(onClick).not.toHaveBeenCalled();
});

it('does not submit its form', async () => {
  const onSubmit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  await mountForm(
    <form onSubmit={onSubmit}>
      <Button type="submit" disabledReason="Fill in the amount">
        Save
      </Button>
    </form>,
  );
  await click(document.querySelector('button'));
  expect(onSubmit).not.toHaveBeenCalled();
});

it('keeps its look, name and ref', async () => {
  const ref = createRef<HTMLButtonElement>();
  const { container } = await mountForm(
    <>
      <Button
        variant="secondary"
        size="small"
        aria-label="Send quotation"
        disabledReason="No email address"
        ref={ref}
      >
        Send
      </Button>
      <Button variant="secondary" size="small">
        Plain
      </Button>
    </>,
  );
  const [blocked, plain] = Array.from(container.querySelectorAll('button'));
  expect(ref.current).toBe(blocked);
  expect(blocked!.getAttribute('aria-disabled')).toBe('true');
  expect(blocked!.className).toBe(plain!.className);
  expect(blocked!.getAttribute('aria-label')).toBe('Send quotation');
});

it('describes the reason to a screen reader however focus arrives, with no key press', async () => {
  await mountForm(
    <Button disabledReason="Add a customer first" aria-describedby="caller-hint">
      Create invoice
    </Button>,
  );
  const button = document.querySelector('button')!;
  // Focus from a skip link, a script or a screen reader's cursor: no key, so the bubble stays shut.
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    button.focus();
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(visible()).toBeNull();
  const ids = button.getAttribute('aria-describedby')!.split(' ');
  expect(ids[0]).toBe('caller-hint');
  expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain(
    'Add a customer first',
  );
});

it('keeps a single description of the reason while the bubble is open', async () => {
  await mountForm(<Button disabledReason="Add a customer first">Create invoice</Button>);
  const button = document.querySelector('button')!;
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    button.focus();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(visible()?.textContent).toContain('Add a customer first');
  const ids = button.getAttribute('aria-describedby')!.split(' ');
  const texts = ids.map((id) => document.getElementById(id)?.textContent ?? '');
  expect(texts.filter((text) => text.includes('Add a customer first'))).toHaveLength(1);
});
