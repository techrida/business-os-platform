// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';
import { Combobox } from './combobox';
import type { ComboboxOption } from './combobox-model';
import { Dialog } from './dialog';

let mounted: Awaited<ReturnType<typeof mountForm>>;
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
  document.body.innerHTML = '';
});

const PEOPLE: readonly ComboboxOption[] = [
  { id: 'u1', label: 'Aarav Sharma', description: 'Sales' },
  { id: 'u2', label: 'Bina Gurung', description: 'Finance' },
  { id: 'u3', label: 'Chandra Lama', description: 'Operations' },
];

function Host({
  initial = '',
  onChange,
  onSubmit,
}: {
  initial?: string;
  onChange?: (id: string) => void;
  onSubmit?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      <Combobox
        label="Owner"
        options={PEOPLE}
        value={value}
        onChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
        open={open}
        onOpenChange={setOpen}
        placeholder="Search staff"
      />
    </form>
  );
}

async function key(target: Element, name: string) {
  await act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
    target.dispatchEvent(
      new KeyboardEvent('keyup', { key: name, bubbles: true, cancelable: true }),
    );
    return Promise.resolve();
  });
}

it('navigates with Arrows, Home, End, typeahead filtering, Enter and Escape', async () => {
  const seen: string[] = [];
  const onSubmit = vi.fn();
  mounted = await mountForm(<Host onChange={(id) => seen.push(id)} onSubmit={onSubmit} />);
  const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  input.focus();

  await key(input, 'ArrowDown');
  expect(document.querySelector('[role="listbox"]')).not.toBeNull();
  const activeOption = () => {
    const id = input.getAttribute('aria-activedescendant');
    return id ? document.getElementById(id)?.textContent?.trim() : null;
  };
  expect(activeOption()).toContain('Aarav Sharma');

  await key(input, 'End');
  expect(activeOption()).toContain('Chandra Lama');

  await key(input, 'Home');
  expect(activeOption()).toContain('Aarav Sharma');

  await key(input, 'Escape');
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(seen).toEqual([]);

  await fill(input, 'Bina');
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
  await key(input, 'Enter');
  expect(seen).toEqual(['u2']);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')).toBeNull();
});

it('portals through React Aria Popover and flips above when near the viewport bottom', async () => {
  const origViewport = window.visualViewport;
  const origClientHeight = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientHeight',
  );
  const origClientWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth');
  const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');

  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: {
      width: 1440,
      height: 900,
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
      scale: 1,
      addEventListener() {},
      removeEventListener() {},
    },
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: 900,
  });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1440,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-placement') || this.querySelector('[role="listbox"]')
        ? 180
        : 42;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return 260;
    },
  });

  try {
    mounted = await mountForm(<Host />);
    const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.getBoundingClientRect = () => new DOMRect(100, 800, 260, 42);
    await click(input);
    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    const popover = listbox.closest<HTMLElement>('[data-placement]')!;
    expect(popover).not.toBeNull();
    // Portalled to body, not stuck inside the form wrapper.
    expect(mounted.container.contains(popover)).toBe(false);
    expect(popover.getAttribute('data-placement')).toBe('top');
    expect(popover.style.bottom).toBe('108px');
    expect(popover.style.maxHeight).toBe('784px');
  } finally {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: origViewport });
    if (origClientHeight) {
      Object.defineProperty(document.documentElement, 'clientHeight', origClientHeight);
    }
    if (origClientWidth) {
      Object.defineProperty(document.documentElement, 'clientWidth', origClientWidth);
    }
    if (origOffsetHeight) {
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
    }
    if (origOffsetWidth) {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
    }
  }
});

it('portals into the dialog container instead of being clipped by the scrolling dialog body', async () => {
  mounted = await mountForm(
    <Dialog open title="Pick owner">
      <Host />
    </Dialog>,
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const form = dialog.querySelector('form')!;
  const input = dialog.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  await click(input);
  const listbox = document.querySelector('[role="listbox"]')!;
  expect(dialog.contains(listbox)).toBe(true);
  expect(form.contains(listbox)).toBe(false);
});

it('shows the label and muted description when closed, the label alone while focused, and posts the id by name', async () => {
  mounted = await mountForm(
    <form>
      <Combobox
        label="Owner"
        options={PEOPLE}
        value="u1"
        onChange={() => undefined}
        open={false}
        onOpenChange={() => undefined}
        showDescriptionWhenClosed
        name="ownerId"
      />
    </form>,
  );
  const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(input.value).toBe('Aarav Sharma Sales');
  expect(mounted.container.querySelector<HTMLInputElement>('input[name="ownerId"]')?.value).toBe(
    'u1',
  );
  await act(() => {
    input.focus();
    return Promise.resolve();
  });
  expect(input.value).toBe('Aarav Sharma');
});

it('offers a trailing custom "Create" row for text that matches nothing, and shows the option an empty value stands for', async () => {
  const added: string[] = [];
  mounted = await mountForm(
    <form>
      <Combobox
        label="Company"
        options={PEOPLE}
        value=""
        emptyStandsFor="u2"
        onChange={() => undefined}
        open
        onOpenChange={() => undefined}
        addOption={{ onAdd: (t) => added.push(t), label: (t) => `Create "${t}"` }}
      />
    </form>,
  );
  const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(input.value).toBe('Bina Gurung');
  await fill(input, 'Zed Corp');
  const rows = [...document.querySelectorAll('[role="option"]')];
  expect(rows.at(-1)?.textContent).toContain('Create "Zed Corp"');
  await click(rows.at(-1)!);
  expect(added).toEqual(['Zed Corp']);
});

it('points to a whitespace-free option ID for Network switch', async () => {
  mounted = await mountForm(
    <Combobox
      label="Title"
      open
      onOpenChange={() => {}}
      value=""
      onChange={() => {}}
      options={[{ id: 'Network switch', label: 'Network switch' }]}
    />,
  );
  const input = mounted.container.querySelector('[role="combobox"]')!;
  await key(input, 'ArrowDown');
  const id = input.getAttribute('aria-activedescendant')!;
  expect(id).not.toMatch(/\s/);
  expect(document.getElementById(id)?.textContent).toContain('Network switch');
});

it('announces the Add row in an empty catalog', async () => {
  mounted = await mountForm(
    <Combobox
      label="Title"
      open
      onOpenChange={() => {}}
      value=""
      onChange={() => {}}
      options={[]}
      addOption={{ always: true, onAdd: () => {} }}
    />,
  );
  await fill(mounted.container.querySelector('input'), 'Cable');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('1 result available');
});

it('keeps the Add option mounted and clickable when the title opens near the viewport edge', async () => {
  const title = 'QA fixture training';
  function Title() {
    const [text, setText] = useState('');
    const [open, setOpen] = useState(false);
    return (
      <Combobox
        label="Title (line 1)"
        value=""
        options={[]}
        open={open}
        onOpenChange={setOpen}
        onChange={setText}
        inlineEdit={{ text, onType: setText, multiline: true }}
        name="description"
        addOption={{ onAdd: setText }}
      />
    );
  }
  // At the viewport edge scrollIntoView scrolls the document as well as the list.
  Element.prototype.scrollIntoView = () => {
    requestAnimationFrame(() => document.dispatchEvent(new Event('scroll')));
  };
  mounted = await mountForm(<Title />);
  const input = mounted.container.querySelector('textarea')!;
  const rect = vi
    .spyOn(input, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(24, 60, 180, 24));
  await act(() => Promise.resolve(input.focus()));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, title);
  await act(() => {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
  const option = document.querySelector('[role="option"]')!;
  const panel = document.querySelector('[role="listbox"]')!.parentElement!;
  const previousTop = panel.style.top;
  rect.mockReturnValue(new DOMRect(24, 32, 180, 24));
  await act(() => {
    input.dispatchEvent(new Event('scroll'));
    return Promise.resolve();
  });
  expect(panel.style.top).toBe(previousTop);
  // Chromium delivers the focus-induced document scroll after the list opens.
  await act(() => {
    document.dispatchEvent(new Event('scroll'));
    return Promise.resolve();
  });
  expect(panel.style.top).not.toBe(previousTop);
  expect(option.textContent).toBe('Add "' + title + '"');
  await act(
    async () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(option.isConnected).toBe(true);
  expect(document.querySelector('[role="option"]')).toBe(option);
  await click(option);
  expect(
    mounted.container.querySelector<HTMLInputElement>('input[name="description"]')?.value,
  ).toBe(title);
});

it('repositions when new results resize the open panel', async () => {
  const callbacks = new Map<Element, () => void>();
  class Observer {
    constructor(private callback: (entries: { target: Element }[]) => void) {}
    observe(node: Element) {
      callbacks.set(node, () => this.callback([{ target: node }]));
    }
    unobserve(node: Element) {
      callbacks.delete(node);
    }
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  try {
    function Results() {
      const [options, setOptions] = useState(PEOPLE.slice(0, 1));
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOptions([...PEOPLE])}>Load</button>
          <Combobox
            label="Owner"
            value=""
            onChange={() => {}}
            options={options}
            open={open}
            onOpenChange={setOpen}
          />
        </>
      );
    }
    mounted = await mountForm(<Results />);
    const trigger = mounted.container.querySelector('input')!;
    await click(trigger);
    await click(mounted.container.querySelector('button'));
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(3);
    const panel = document.querySelector('[role="listbox"]')!.parentElement!;
    const measure = vi.spyOn(trigger, 'getBoundingClientRect');
    await act(() => Promise.resolve(callbacks.get(panel)?.()));
    expect(measure).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('commits inline text when its trigger scrolls outside its container', async () => {
  const commitText = vi.fn();
  function Editor() {
    const [open, setOpen] = useState(false);
    return (
      <section style={{ overflowY: 'auto' }}>
        <Combobox
          label="Title"
          value=""
          onChange={() => {}}
          options={[]}
          open={open}
          onOpenChange={setOpen}
          inlineEdit={{ text: '', onType: commitText }}
        />
      </section>
    );
  }
  mounted = await mountForm(<Editor />);
  const input = mounted.container.querySelector('input')!;
  await fill(input, 'Draft');
  const section = mounted.container.querySelector('section')!;
  Object.defineProperty(section, 'clientHeight', { value: 100 });
  vi.spyOn(section, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 300, 100));
  vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 150, 100, 20));
  expect(document.querySelector('[role="listbox"]')).toBeTruthy();
  commitText.mockClear();
  await act(() => {
    section.dispatchEvent(new Event('scroll'));
    return Promise.resolve();
  });
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(commitText).toHaveBeenCalledWith('Draft');
});

it('dismisses through the hidden button without selecting', async () => {
  const change = vi.fn();
  mounted = await mountForm(<Host onChange={change} />);
  await click(mounted.container.querySelector('input'));
  const panel = document.querySelector('[role="listbox"]')!.parentElement!;
  const dismiss = panel.querySelector('button[aria-label="Dismiss"]');
  expect(dismiss).toBeTruthy();
  await click(dismiss);
  expect(panel.isConnected).toBe(false);
  expect(change).not.toHaveBeenCalled();
});

function RequiredHost({ requiredMessage }: { requiredMessage?: string }) {
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  return (
    <form noValidate>
      <Combobox
        label="Owner"
        options={PEOPLE}
        value={value}
        onChange={setValue}
        open={open}
        onOpenChange={setOpen}
        placeholder="Search staff"
        required
        {...(requiredMessage === undefined ? {} : { requiredMessage })}
      />
    </form>
  );
}

it('a required combobox with nothing chosen makes its form invalid until an option is chosen', async () => {
  mounted = await mountForm(<RequiredHost />);
  const form = mounted.container.querySelector('form')!;
  const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(form.checkValidity()).toBe(false);
  expect(input.validationMessage).toBe('Choose one from the list.');
  await click(input);
  const option = [...document.querySelectorAll('[role="option"]')].find((el) =>
    el.textContent?.includes('Bina Gurung'),
  )!;
  await click(option);
  expect(form.checkValidity()).toBe(true);
  expect(input.validationMessage).toBe('');
});

it('an optional, disabled or defaulted combobox stays valid when empty', async () => {
  mounted = await mountForm(
    <>
      <form noValidate>
        <Combobox
          label="Owner"
          options={PEOPLE}
          value=""
          onChange={() => {}}
          open={false}
          onOpenChange={() => {}}
        />
      </form>
      <form noValidate>
        <Combobox
          label="Owner"
          options={PEOPLE}
          value=""
          onChange={() => {}}
          open={false}
          onOpenChange={() => {}}
          required
          disabled
        />
      </form>
      <form noValidate>
        <Combobox
          label="Owner"
          options={PEOPLE}
          value=""
          emptyStandsFor="u1"
          onChange={() => {}}
          open={false}
          onOpenChange={() => {}}
          required
        />
      </form>
    </>,
  );
  const forms = [...mounted.container.querySelectorAll('form')];
  expect(forms).toHaveLength(3);
  expect(forms.map((form) => form.checkValidity())).toEqual([true, true, true]);
});

it("a required combobox gives the browser the caller's message", async () => {
  mounted = await mountForm(<RequiredHost requiredMessage="Choose a reason from the list." />);
  const input = mounted.container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(input.validationMessage).toBe('Choose a reason from the list.');
});

it('free-text mode is not made invalid by required', async () => {
  mounted = await mountForm(
    <form noValidate>
      <Combobox
        label="Reason"
        options={PEOPLE}
        value=""
        onChange={() => {}}
        open={false}
        onOpenChange={() => {}}
        required
        inputValue=""
        onInputChange={() => {}}
      />
    </form>,
  );
  expect(mounted.container.querySelector('form')!.checkValidity()).toBe(true);
});
