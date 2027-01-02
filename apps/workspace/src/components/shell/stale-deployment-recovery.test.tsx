// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, settle } from '@/test/form-interactions';
import {
  captureLeadForm,
  markStaleRecovery,
  readRecovery,
  setRecoveryAccount,
} from '@/lib/form-recovery';

const location = vi.hoisted(() => ({ pathname: '/leads/new' }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => location.pathname,
}));

const { FormRecovery } = await import('./form-recovery');
const { StaleDeploymentRecovery } = await import('./stale-deployment-recovery');

const LEAD_FIELDS: Record<string, string> = {
  title: 'Dispatch automation',
  source: 'referral',
  email: 'sunita@binford.example',
  notes: 'Call after 10',
  expectedValue: '1250000',
  ownerUserId: 'owner-id',
  customerId: 'customer-id',
  idempotencyKey: '44444444-4444-4444-8444-444444444444',
};

function leadForm(overrides: Record<string, string> = {}): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...LEAD_FIELDS, ...overrides })) form.set(key, value);
  form.set('phones.0.number', '+9779812345678');
  return form;
}

function LeadLikeForm({ title = '' }: { title?: string }) {
  return (
    <form>
      <input type="hidden" name="idempotencyKey" value={LEAD_FIELDS['idempotencyKey']} />
      <input name="title" defaultValue={title} />
      <input name="source" defaultValue="referral" />
      <input name="email" defaultValue="" />
      <textarea name="notes" defaultValue="" />
      <input name="ownerUserId" defaultValue="owner-id" />
      <input name="customerId" defaultValue="customer-id" />
      <input name="phones.0.number" defaultValue="" />
      <input type="hidden" name="expectedValue" defaultValue="" />
      <button type="submit">Create lead</button>
    </form>
  );
}

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement | null {
  return (
    Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.trim() === name,
    ) ?? null
  );
}

function RerenderHarness({ children }: { children: ReactNode }) {
  const [, setCount] = useState(0);
  return (
    <FormRecovery account="user-a">
      {children}
      <button type="button" onClick={() => setCount((count) => count + 1)}>
        Rerender
      </button>
    </FormRecovery>
  );
}

beforeEach(() => {
  setRecoveryAccount(null);
  location.pathname = '/leads/new';
  window.history.replaceState(null, '', '/leads/new');
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  setRecoveryAccount(null);
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('FormRecovery capture', () => {
  it('keeps safe Create Lead entries in memory, drops internal fields, and writes no storage', async () => {
    const view = await mountForm(
      <FormRecovery account="user-a">
        <LeadLikeForm />
      </FormRecovery>,
    );
    try {
      await fill(view.container.querySelector('input[name="title"]'), 'Dispatch automation');
      await fill(view.container.querySelector('input[name="source"]'), 'cold_outreach');
      await fill(view.container.querySelector('input[name="email"]'), 'sunita@binford.example');
      await fill(view.container.querySelector('textarea[name="notes"]'), 'Call after 10');
      await fill(view.container.querySelector('input[name="phones.0.number"]'), '+9779812345678');
      await fill(view.container.querySelector('input[name="expectedValue"]'), '1250000');

      const snapshot = readRecovery('user-a', '/leads/new');
      expect(snapshot?.entries).toEqual([
        { key: 'title', label: 'Lead title', value: 'Dispatch automation' },
        { key: 'source', label: 'Lead source', value: 'Cold outreach' },
        { key: 'email', label: 'Email', value: 'sunita@binford.example' },
        { key: 'expectedValue', label: 'Expected value', value: '1250000' },
        { key: 'notes', label: 'Notes', value: 'Call after 10' },
        { key: 'phones.0.number', label: 'Phone 1', value: '+9779812345678' },
      ]);
      expect(window.localStorage.length).toBe(0);
      expect(window.sessionStorage.length).toBe(0);

      const form = view.container.querySelector('form');
      if (!form) throw new Error('Missing form');
      const hidden = view.container.querySelector<HTMLInputElement>('input[name="expectedValue"]');
      if (!hidden) throw new Error('Missing hidden input');
      hidden.value = '2100000';
      await fill(view.container.querySelector('input[name="title"]'), 'Dispatch automation 2');
      await fill(view.container.querySelector('input[name="expectedValue"]'), '2100000');
      expect(readRecovery('user-a', '/leads/new')?.entries[0]?.value).toBe('Dispatch automation 2');
      expect(
        readRecovery('user-a', '/leads/new')?.entries.find((e) => e.key === 'expectedValue')?.value,
      ).toBe('2100000');
    } finally {
      await view.unmount();
    }
  });

  it('captures the posted values on submit, including custom hidden controls', async () => {
    const view = await mountForm(
      <FormRecovery account="user-a">
        <LeadLikeForm />
      </FormRecovery>,
    );
    try {
      await fill(view.container.querySelector('input[name="title"]'), 'Submitted lead');
      const hidden = view.container.querySelector<HTMLInputElement>('input[name="expectedValue"]');
      if (!hidden) throw new Error('Missing hidden input');
      hidden.value = '1250000';
      const form = view.container.querySelector('form');
      if (!form) throw new Error('Missing form');
      await act(() =>
        Promise.resolve(
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        ),
      );
      const entries = readRecovery('user-a', '/leads/new')?.entries ?? [];
      expect(entries.find((entry) => entry.key === 'title')?.value).toBe('Submitted lead');
      expect(entries.find((entry) => entry.key === 'expectedValue')?.value).toBe('1250000');
    } finally {
      await view.unmount();
    }
  });
});

describe('FormRecovery after a stale error remounts the form', () => {
  it('shows the kept entries for manual copying without filling the form back', async () => {
    const first = await mountForm(
      <FormRecovery account="user-a">
        <LeadLikeForm />
      </FormRecovery>,
    );
    await fill(first.container.querySelector('input[name="title"]'), 'Dispatch automation');
    await first.unmount();
    markStaleRecovery();

    const remounted = await mountForm(
      <FormRecovery account="user-a">
        <LeadLikeForm />
      </FormRecovery>,
    );
    try {
      const title = remounted.container.querySelector<HTMLInputElement>('input[name="title"]');
      expect(title?.value).toBe('');
      expect(remounted.container.textContent).toContain(
        'Your unsaved entries are still in this tab',
      );
      await click(buttonNamed(remounted.container, 'Show entries'));
      expect(remounted.container.textContent).toContain('Lead title');
      expect(remounted.container.textContent).toContain('Dispatch automation');
      expect(title?.value).toBe('');

      await click(buttonNamed(remounted.container, 'Discard entries'));
      expect(remounted.container.textContent).not.toContain(
        'Your unsaved entries are still in this tab',
      );
      expect(readRecovery('user-a', '/leads/new')).toBeNull();
    } finally {
      await remounted.unmount();
    }
  });

  it('does not show or keep another account entries', async () => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm());
    markStaleRecovery();

    const view = await mountForm(
      <FormRecovery account="user-b">
        <LeadLikeForm />
      </FormRecovery>,
    );
    try {
      expect(view.container.textContent).not.toContain(
        'Your unsaved entries are still in this tab',
      );
      expect(readRecovery('user-a', '/leads/new')).toBeNull();
      expect(readRecovery('user-b', '/leads/new')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('discards entries kept for Create Lead after navigating to another page', async () => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm());
    markStaleRecovery();

    const view = await mountForm(
      <RerenderHarness>
        <LeadLikeForm />
      </RerenderHarness>,
    );
    try {
      expect(view.container.textContent).toContain('Your unsaved entries are still in this tab');
      location.pathname = '/leads';
      window.history.replaceState(null, '', '/leads');
      await click(buttonNamed(view.container, 'Rerender'));
      expect(view.container.textContent).not.toContain(
        'Your unsaved entries are still in this tab',
      );
      expect(readRecovery('user-a', '/leads/new')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe('StaleDeploymentRecovery prompt', () => {
  beforeEach(() => {
    setRecoveryAccount('user-a');
    captureLeadForm('user-a', '/leads/new', leadForm());
    markStaleRecovery();
  });

  it('offers a fresh copy and an explicit reload, never doing either on its own', async () => {
    const open = vi.fn<() => Window | null>(() => window);
    const reload = vi.fn();
    const view = await mountForm(
      <StaleDeploymentRecovery openFreshCopy={open} reloadTab={reload} />,
    );
    try {
      await settle();
      expect(open).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      expect(view.container.textContent).toContain('This tab is out of date');
      expect(view.container.textContent).toContain(
        'Business OS was updated after this tab opened. Nothing was saved.',
      );

      await click(buttonNamed(view.container, 'Open fresh copy'));
      expect(open).toHaveBeenCalledTimes(1);
      expect(reload).not.toHaveBeenCalled();

      await click(buttonNamed(view.container, 'Reload this tab'));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it('opens the current page in a new tab by default and severs opener', async () => {
    const childWindow = { opener: window } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(childWindow);
    const view = await mountForm(<StaleDeploymentRecovery />);
    try {
      await click(buttonNamed(view.container, 'Open fresh copy'));
      expect(open).toHaveBeenCalledWith(window.location.href, '_blank');
      expect(childWindow.opener).toBeNull();
      expect(view.container.textContent).not.toContain('Your browser blocked the new tab.');
    } finally {
      open.mockRestore();
      await view.unmount();
    }
  });

  it('closes the new tab and reports blocked if opener cannot be severed', async () => {
    const close = vi.fn();
    const lockedChild = { close } as unknown as Window;
    Object.defineProperty(lockedChild, 'opener', {
      set() {
        throw new Error('read-only opener');
      },
      configurable: true,
    });
    const open = vi.spyOn(window, 'open').mockReturnValue(lockedChild);
    const view = await mountForm(<StaleDeploymentRecovery />);
    try {
      await click(buttonNamed(view.container, 'Open fresh copy'));
      expect(close).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).toContain(
        'Your browser blocked the new tab. Allow pop-ups and try again.',
      );
    } finally {
      open.mockRestore();
      await view.unmount();
    }
  });

  it('says when the browser blocked or threw opening the new tab', async () => {
    const view = await mountForm(
      <StaleDeploymentRecovery openFreshCopy={() => null} reloadTab={vi.fn()} />,
    );
    try {
      await click(buttonNamed(view.container, 'Open fresh copy'));
      expect(view.container.textContent).toContain(
        'Your browser blocked the new tab. Allow pop-ups and try again.',
      );
    } finally {
      await view.unmount();
    }

    const throwingView = await mountForm(
      <StaleDeploymentRecovery
        openFreshCopy={() => {
          throw new Error('blocked');
        }}
        reloadTab={vi.fn()}
      />,
    );
    try {
      await click(buttonNamed(throwingView.container, 'Open fresh copy'));
      expect(throwingView.container.textContent).toContain(
        'Your browser blocked the new tab. Allow pop-ups and try again.',
      );
    } finally {
      await throwingView.unmount();
    }
  });

  it('lists the entries for manual copying and copies them only when asked', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const view = await mountForm(
      <StaleDeploymentRecovery openFreshCopy={() => window} reloadTab={vi.fn()} />,
    );
    try {
      expect(writeText).not.toHaveBeenCalled();
      const disclosure = buttonNamed(view.container, 'Unsaved entries from this tab');
      const panel = document.getElementById(disclosure?.getAttribute('aria-controls') ?? '');
      expect(panel?.hasAttribute('hidden')).toBe(true);
      expect(view.container.textContent).toContain('Dispatch automation');
      await click(disclosure);
      expect(panel?.hasAttribute('hidden')).toBe(false);
      expect(view.container.textContent).toContain('Lead title');
      expect(view.container.textContent).toContain('Dispatch automation');
      await click(buttonNamed(view.container, 'Copy entries'));
      await settle();
      expect(writeText).toHaveBeenCalledWith(
        'Lead title: Dispatch automation\nLead source: Referral\nEmail: sunita@binford.example\nExpected value: 1250000\nNotes: Call after 10\nPhone 1: +9779812345678',
      );
      expect(buttonNamed(view.container, 'Copied')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('says when copying is unavailable', async () => {
    const view = await mountForm(
      <StaleDeploymentRecovery openFreshCopy={() => window} reloadTab={vi.fn()} />,
    );
    try {
      await click(buttonNamed(view.container, 'Unsaved entries from this tab'));
      await click(buttonNamed(view.container, 'Copy entries'));
      await settle();
      expect(view.container.textContent).toContain(
        'Could not copy. Select the entries to copy them manually.',
      );
    } finally {
      await view.unmount();
    }
  });
});
