// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import { choose, click, mountForm } from '@/test/form-interactions';

// PROD-U31: the Lead owner card's Sales head may be a hidden user (a service user, the first-instance admin). The
// card names them as what an unset value means, and never offers them as a choice, so nobody can pin them.

vi.mock('server-only', () => ({}));
vi.mock('./actions', () => ({
  saveSettingsPageAction: vi.fn(),
  saveCardAction: vi.fn(),
  resetSettingAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
const admin = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => admin);
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { loadFields } = await import('./load-fields');
const { SettingsForm } = await import('./settings-form');
const { SettingCard } = await import('./setting-card');

const KEY = 'crm.default_lead_owner' as const;
const HIDDEN = '9b1e2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const RAM = '3f0c5a52-7c2e-4d0b-9a55-0e8d1d6a3b11';
const SITA = '7a1e2b3c-4d5e-4f60-8a7b-8c9d0e1f2a3b';
/** GET /v1/admin/settings/crm.default_lead_owner/people with a hidden Sales head. */
const PEOPLE = {
  options: [
    { userId: RAM, displayName: 'Ram Thapa', role: 'Sales' },
    { userId: SITA, displayName: 'Sita Rai', role: 'Sales' },
  ],
  fallback: { userId: HIDDEN, displayName: 'Setup Admin', role: 'Head · Sales' },
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.history.replaceState(null, '', '/settings/sales');
  admin.getSetting.mockResolvedValue({ key: KEY, value: null, version: null });
});

describe('PROD-U31: a hidden Sales head on the Lead owner card', () => {
  it('names them in the closed box while nothing is chosen, and never offers them in the list', async () => {
    const loaded = await loadFields({ accessToken: 't' } as Session, [KEY], () =>
      Promise.resolve(PEOPLE as never),
    );
    if (!loaded.ok) throw new Error(loaded.message);
    const mounted = await mountForm(
      <SettingsForm section="sales" fields={loaded.data}>
        <SettingCard title="Lead owner" fields={loaded.data} />
      </SettingsForm>,
    );
    try {
      const { container } = mounted;
      const posted = () =>
        container.querySelector<HTMLInputElement>(`input[type="hidden"][name="v:${KEY}"]`)!;
      const box = () =>
        posted().parentElement!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      const offered = () =>
        Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? '');

      expect(posted().value).toBe('');
      expect(box().value).toBe('Setup Admin Head · Sales');
      expect(container.textContent).toContain('Nobody chosen, so the Sales head, shown here');

      await choose(container, `v:${KEY}`, 'Sita Rai');
      expect(posted().value).toBe(SITA);
      await click(box());
      expect(offered().length).toBe(PEOPLE.options.length);
      expect(offered().join('|')).not.toContain('Setup Admin');
    } finally {
      await mounted.unmount();
    }
  });
  it('names a saved hidden default owner by name, not as an unavailable person, and keeps them out of the list', async () => {
    const OWNER = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
    admin.getSetting.mockResolvedValue({ key: KEY, value: OWNER, version: 2 });
    const loaded = await loadFields({ accessToken: 't' } as Session, [KEY], () =>
      Promise.resolve({
        ...PEOPLE,
        current: { userId: OWNER, displayName: 'Service Desk', role: 'Sales' },
      } as never),
    );
    if (!loaded.ok) throw new Error(loaded.message);
    const mounted = await mountForm(
      <SettingsForm section="sales" fields={loaded.data}>
        <SettingCard title="Lead owner" fields={loaded.data} />
      </SettingsForm>,
    );
    try {
      const { container } = mounted;
      const posted = container.querySelector<HTMLInputElement>(
        `input[type="hidden"][name="v:${KEY}"]`,
      )!;
      const box = posted.parentElement!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      expect(posted.value).toBe(OWNER);
      expect(box.value).toBe('Service Desk Sales');
      expect(container.textContent).not.toContain('Unavailable person');
    } finally {
      await mounted.unmount();
    }
  });
});
