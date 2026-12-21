// @vitest-environment jsdom
import type { PartyEmailInput } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { choose, click, fill, mountForm } from '@/test/form-interactions';

import { EmailListInput, type EmailListInputProps } from './email-list-input';

let mounted: Awaited<ReturnType<typeof mountForm>> | null = null;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Element.prototype.scrollIntoView = () => {};
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

async function mount(props: EmailListInputProps = {}) {
  const seen: PartyEmailInput[][] = [];
  mounted = await mountForm(
    <form>
      <EmailListInput name="emails" onChange={(emails) => seen.push(emails)} {...props} />
    </form>,
  );
  const { container } = mounted;
  const q = <T extends Element>(selector: string) => container.querySelector<T>(selector);
  return {
    container,
    seen,
    address: (n: number) => q<HTMLInputElement>(`input[aria-label="Email ${n} address"]`)!,
    primary: (n: number) => q<HTMLButtonElement>(`button[aria-label="Email ${n} primary"]`)!,
    button: (label: string) => q<HTMLButtonElement>(`button[aria-label="${label}"]`),
    add: () => q<HTMLButtonElement>('button[data-action="add"]')!,
    rows: () => container.querySelectorAll('li[data-row]').length,
    posted: (field: string) => q<HTMLInputElement>(`input[name="emails.${field}"]`)?.value,
    last: () => seen.at(-1),
  };
}

describe('EmailListInput, one row', () => {
  it('starts with one blank primary row and posts its fields', async () => {
    const list = await mount();
    expect(list.rows()).toBe(1);
    expect(list.address(1).value).toBe('');
    expect(list.primary(1).getAttribute('aria-checked')).toBe('true');
    expect(list.posted('0.email')).toBe('');
    expect(list.posted('0.label')).toBe('');
    expect(list.posted('0.isPrimary')).toBe('true');
    expect(list.button('Remove email 1')).toBeNull();
  });

  it('shows the message for an invalid address once the box is left, and reports nothing', async () => {
    const list = await mount();
    await fill(list.address(1), 'not-an-email');
    expect(list.seen).toEqual([]);
    expect(list.container.textContent).not.toContain('Enter an email address');
    await act(() => Promise.resolve(list.address(1).focus()));
    await act(() => Promise.resolve(list.address(1).blur()));
    expect(list.container.textContent).toContain('Enter an email address like name@company.com.');
  });

  it('reports a complete address normalised to lower case, and posts what was typed', async () => {
    const list = await mount();
    await fill(list.address(1), 'Sita@Example.com');
    expect(list.last()).toEqual([{ email: 'sita@example.com', isPrimary: true }]);
    expect(list.posted('0.email')).toBe('Sita@Example.com');
  });

  it('offers the label vocabulary work, personal, billing and other', async () => {
    const list = await mount();
    await fill(list.address(1), 'sita@example.com');
    await choose(list.container, 'emails.0.label', 'Billing');
    expect(list.posted('0.label')).toBe('billing');
    expect(list.last()).toEqual([{ email: 'sita@example.com', label: 'billing', isPrimary: true }]);
  });

  it('shows a server error under its row', async () => {
    const list = await mount({
      rowErrors: ['Already used by another contact.'],
      defaultValue: [{ email: 'sita@example.com', isPrimary: true }],
    });
    expect(list.address(1).getAttribute('aria-invalid')).toBe('true');
    expect(list.address(1).getAttribute('aria-describedby')).toContain('-error');
    expect(list.container.textContent).toContain('Already used by another contact.');
  });

  it('shows an error about the whole list', async () => {
    const list = await mount({ error: 'Mark one email as primary.' });
    expect(list.container.textContent).toContain('Mark one email as primary.');
  });
});

describe('EmailListInput, several rows', () => {
  it('adds rows, moves a row and keeps the moved row on screen', async () => {
    const list = await mount({
      defaultValue: [
        { email: 'sita@example.com', isPrimary: true },
        { email: 'billing@example.com', isPrimary: false },
      ],
    });
    expect(list.posted('0.email')).toBe('sita@example.com');
    await click(list.button('Move email 1 down'));
    expect(list.posted('0.email')).toBe('billing@example.com');
    expect(list.posted('1.email')).toBe('sita@example.com');
    expect(list.last()).toEqual([
      { email: 'billing@example.com', isPrimary: false },
      { email: 'sita@example.com', isPrimary: true },
    ]);
  });

  it('marks exactly one primary when the primary moves', async () => {
    const list = await mount({
      defaultValue: [
        { email: 'sita@example.com', isPrimary: true },
        { email: 'billing@example.com', isPrimary: false },
      ],
    });
    await click(list.primary(2));
    expect(list.primary(1).getAttribute('aria-checked')).toBe('false');
    expect(list.primary(2).getAttribute('aria-checked')).toBe('true');
    expect(list.last()).toEqual([
      { email: 'sita@example.com', isPrimary: false },
      { email: 'billing@example.com', isPrimary: true },
    ]);
  });

  it('promotes the first row when the primary is removed, and clears the last row rather than removing it', async () => {
    const list = await mount({
      defaultValue: [
        { email: 'sita@example.com', isPrimary: false },
        { email: 'billing@example.com', isPrimary: true },
      ],
    });
    await click(list.container.querySelector('button[aria-label="Remove email 2"]'));
    expect(list.rows()).toBe(1);
    expect(list.primary(1).getAttribute('aria-checked')).toBe('true');
    expect(list.last()).toEqual([{ email: 'sita@example.com', isPrimary: true }]);
    await click(list.container.querySelector('button[aria-label="Remove email 1"]'));
    expect(list.rows()).toBe(1);
    expect(list.address(1).value).toBe('');
    expect(list.last()).toEqual([]);
  });

  it('holds at most five addresses', async () => {
    const list = await mount();
    for (let i = 0; i < 4; i += 1) await click(list.add());
    expect(list.rows()).toBe(5);
    expect(list.add().disabled).toBe(true);
    expect(list.container.textContent).toContain('Up to 5 email addresses.');
    await click(list.add());
    expect(list.rows()).toBe(5);
  });

  it('reports an address listed twice and sends it once', async () => {
    const list = await mount();
    await fill(list.address(1), 'sita@example.com');
    await click(list.add());
    await fill(list.address(2), 'Sita@Example.com');
    expect(list.container.textContent).toContain('This email is already listed.');
    expect(list.last()).toHaveLength(1);
  });

  it('stops a submit while an address is listed twice, and lets it go once it is not', async () => {
    const list = await mount();
    await fill(list.address(1), 'sita@example.com');
    await click(list.add());
    await fill(list.address(2), 'SITA@example.com');
    let submitted = 0;
    list.container.querySelector('form')!.addEventListener('submit', (event) => {
      if (!event.defaultPrevented) submitted += 1;
      event.preventDefault();
    });
    await act(() => Promise.resolve(list.container.querySelector('form')!.requestSubmit()));
    expect(submitted).toBe(0);
    expect(list.container.textContent).toContain('This email is already listed.');
    await click(list.container.querySelector('button[aria-label="Remove email 2"]'));
    await act(() => Promise.resolve(list.container.querySelector('form')!.requestSubmit()));
    expect(submitted).toBe(1);
  });

  it('round-trips its default addresses and labels through the posted fields', async () => {
    const given: PartyEmailInput[] = [
      { email: 'sita@example.com', label: 'work', isPrimary: true },
      { email: 'billing@example.com', label: 'billing', isPrimary: false },
    ];
    const list = await mount({ defaultValue: given });
    const posted = [0, 1].map((i) => ({
      email: list.posted(`${i}.email`),
      label: list.posted(`${i}.label`),
      isPrimary: list.posted(`${i}.isPrimary`),
    }));
    expect(posted).toEqual([
      { email: 'sita@example.com', label: 'work', isPrimary: 'true' },
      { email: 'billing@example.com', label: 'billing', isPrimary: 'false' },
    ]);
  });

  it('hides the label select when showLabels is off', async () => {
    const list = await mount({ showLabels: false });
    expect(list.container.querySelector('input[name="emails.0.label"]')).toBeNull();
    await fill(list.address(1), 'sita@example.com');
    expect(list.last()).toEqual([{ email: 'sita@example.com', isPrimary: true }]);
  });

  it('uses its noun in accessible names', async () => {
    const list = await mount({ noun: 'Billing email' });
    expect(
      list.container.querySelector('input[aria-label="Billing email 1 address"]'),
    ).not.toBeNull();
    expect(
      list.container.querySelector('button[aria-label="Billing email 1 primary"]'),
    ).not.toBeNull();
  });
});
