import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { canOpenSection, SETTINGS_GROUPS, settingsSection } from '@/lib/settings-nav';
import type { Session } from '@/lib/session';

// Settings > Messages to customers and vendors (card A-19): the six outbound switches, each off in a new company.
// The API lets only admin.settings.write read or change one, and the section is gated on the same permission, so
// a finance-settings grant alone does not open the page.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/outbound-messages',
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const admin = vi.hoisted(() => ({ getSetting: vi.fn(), putSetting: vi.fn() }));
vi.mock('@/lib/api-admin', () => admin);

const { default: OutboundMessagesSettingsPage, metadata } = await import('./page');

const SWITCHES = [
  ['outbound.payment_reminders', 'Payment reminders to customers'],
  ['outbound.payment_notices', 'Payment notices and the rejection reason'],
  ['outbound.customer_statement', 'Statement in the customer portal'],
  ['outbound.contract_signing', 'Contract signing requests'],
  ['outbound.vendor_emails', 'Emails to vendors'],
  ['outbound.vendor_payment_status', 'Payment status in the vendor portal'],
] as const;

function persona(token: string, roles: string[], ...permissions: string[]): void {
  getMe.mockImplementation((asked) =>
    Promise.resolve(
      asked === token
        ? { permissions: permissions.map((permission) => ({ permission, scope: 'all' })) }
        : {},
    ),
  );
  getSession.mockResolvedValue({ accessToken: token, orgKind: 'staff', roles } as Session);
}

const render = async () =>
  renderToStaticMarkup((await OutboundMessagesSettingsPage()) as ReactElement);

/** Every key answers off with no saved version, as in a new company. */
function allOff(): void {
  admin.getSetting.mockImplementation((_session: unknown, key: string) =>
    Promise.resolve({ key, value: false, version: null, writable: true }),
  );
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The `aria-checked` of the checkbox whose label reads `label`. */
function checkedOf(html: string, label: string): string | undefined {
  const pattern = `<label[^>]*for="([^"]+)"[^>]*><button[^>]*>(?:(?!</button>).)*</button><input[^>]*/>${escapeRegExp(label)}</label>`;
  const forId = html.match(new RegExp(pattern))?.[1];
  if (!forId) return undefined;
  const box = html.match(new RegExp(`<button[^>]*id="${escapeRegExp(forId)}"[^>]*>`))?.[0];
  return box?.match(/aria-checked="([^"]+)"/)?.[1];
}

beforeEach(() => {
  vi.clearAllMocks();
  allOff();
});

describe('the Messages to customers and vendors page', () => {
  it('is titled for the browser tab and shows both cards to the Founder', async () => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    const html = await render();
    expect(metadata.title).toBe('Messages to customers and vendors · Business OS');
    expect(html).toContain('Messages to customers and vendors');
    expect(html).toContain('Messages to customers');
    expect(html).toContain('Messages to vendors');
  });

  it('shows the six switches, each off in a new company', async () => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    const html = await render();
    for (const [key, label] of SWITCHES) {
      expect(admin.getSetting).toHaveBeenCalledWith(expect.anything(), key);
      expect(html).toContain(label);
      expect(checkedOf(html, label)).toBe('false');
    }
    expect(admin.getSetting).toHaveBeenCalledTimes(SWITCHES.length);
    expect(html.match(/role="checkbox"/g)).toHaveLength(6);
  });

  it('shows a saved switch as on', async () => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    admin.getSetting.mockImplementation((_session: unknown, key: string) =>
      Promise.resolve(
        key === 'outbound.customer_statement'
          ? { key, value: true, version: 2, writable: true }
          : { key, value: false, version: null, writable: true },
      ),
    );
    const html = await render();
    for (const [key, label] of SWITCHES) {
      expect(checkedOf(html, label)).toBe(key === 'outbound.customer_statement' ? 'true' : 'false');
    }
  });

  it('keeps the vendor card when the customer switches cannot be read', async () => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    admin.getSetting.mockImplementation((_session: unknown, key: string) =>
      key === 'outbound.payment_reminders'
        ? Promise.reject(new Error('unavailable'))
        : Promise.resolve({ key, value: false, version: null, writable: true }),
    );
    const html = await render();
    expect(html).not.toContain('Payment reminders to customers');
    expect(html).toContain('Emails to vendors');
  });

  it('a finance-settings holder without admin.settings.write is sent away', async () => {
    persona('accountant-live', ['accountant'], 'settings.finance.write');
    await expect(render()).rejects.toThrow('REDIRECT:/settings/terms');
    expect(admin.getSetting).not.toHaveBeenCalled();

    expect(settingsSection('outbound-messages')).toMatchObject({
      label: 'Messages to customers and vendors',
      href: '/settings/outbound-messages',
      ready: true,
      permission: 'admin.settings.write',
    });
    const organisation = SETTINGS_GROUPS.find((group) => group.id === 'organisation');
    expect(organisation?.sections.map((section) => section.id)).toContain('outbound-messages');
    const section = settingsSection('outbound-messages');
    expect(canOpenSection(section, (p) => p === 'admin.settings.write')).toBe(true);
    expect(canOpenSection(section, (p) => p === 'settings.finance.write')).toBe(false);
  });
});
