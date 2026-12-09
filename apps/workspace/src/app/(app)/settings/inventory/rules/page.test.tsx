import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// Settings > Inventory > Stock rules (P7 S00): the Management approval amount for stock adjustments and the blind
// count default. Only admin.settings.write changes either (settingEditors in apps/api settings-access.ts), and the
// section is gated on the same permission.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/inventory/rules',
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
const admin = vi.hoisted(() => ({
  getSetting: vi.fn(),
  putSetting: vi.fn(),
}));
vi.mock('@/lib/api-admin', () => admin);

const { default: StockRulesPage, metadata } = await import('./page');
const { saveSettingsPageAction } = await import('../../_components/actions');
const { CARD_KEYS } = await import('../../_components/card-keys');

const AMOUNT = 'inventory.adjustment.management_npr' as const;
const BLIND = 'inventory.count.blind_default' as const;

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

const render = async () => renderToStaticMarkup(await StockRulesPage());

beforeEach(() => {
  vi.clearAllMocks();
  admin.getSetting.mockImplementation((_session: unknown, key: string) =>
    Promise.resolve(
      key === AMOUNT
        ? { key, value: null, version: null, writable: true }
        : { key, value: true, version: 2, writable: true },
    ),
  );
});

describe('the Stock rules page', () => {
  it('shows both cards to a settings admin, with an empty amount when none is set', async () => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    const html = await render();
    expect(admin.getSetting).toHaveBeenCalledWith(expect.anything(), AMOUNT);
    expect(admin.getSetting).toHaveBeenCalledWith(expect.anything(), BLIND);
    for (const text of [
      'Stock rules',
      'Stock adjustments',
      'Stock counts',
      'Management also approves above (NPR)',
      'Leave empty and Management approves every adjustment.',
      'Hide the system quantity while counting',
    ]) {
      expect(html).toContain(text);
    }
    const input = html.match(
      /<input[^>]*name="v:inventory\.adjustment\.management_npr"[^>]*>/,
    )?.[0];
    expect(input).toBeDefined();
    expect(input).toContain('value=""');
  });

  it('is titled for the browser tab', () => {
    expect(metadata.title).toBe('Stock rules · Business OS');
  });

  it('sends away a person without admin.settings.write', async () => {
    persona('accountant-live', ['accountant'], 'settings.finance.write');
    await expect(render()).rejects.toThrow('REDIRECT:');
    expect(admin.getSetting).not.toHaveBeenCalled();
  });
});

describe('saving the Stock rules', () => {
  beforeEach(() => {
    persona('founder-live', ['founder'], 'admin.settings.write');
    admin.putSetting.mockResolvedValue({ version: 3 });
  });

  it('saves the trimmed amount', async () => {
    await expect(
      saveSettingsPageAction('inventory-rules', [
        { key: AMOUNT, value: { kind: 'text', value: ' 150000.5 ' }, expectedVersion: null },
      ]),
    ).resolves.toMatchObject({ status: 'ok' });
    expect(admin.putSetting).toHaveBeenCalledWith(expect.anything(), AMOUNT, '150000.5', null);
  });

  it('saves an empty amount as no amount', async () => {
    await expect(
      saveSettingsPageAction('inventory-rules', [
        { key: AMOUNT, value: { kind: 'text', value: '' }, expectedVersion: null },
      ]),
    ).resolves.toMatchObject({ status: 'ok' });
    expect(admin.putSetting).toHaveBeenCalledWith(expect.anything(), AMOUNT, null, null);
  });

  it('refuses a third decimal before any write', async () => {
    const result = await saveSettingsPageAction('inventory-rules', [
      { key: AMOUNT, value: { kind: 'text', value: '150000.555' }, expectedVersion: null },
    ]);
    expect(result.status).toBe('error');
    expect(result.fieldErrors[AMOUNT]).toBe(
      'Enter an amount of 0 or more with up to two decimal places.',
    );
    expect(admin.putSetting).not.toHaveBeenCalled();
  });

  it('saves the blind count switch', async () => {
    await expect(
      saveSettingsPageAction('inventory-rules', [
        { key: BLIND, value: { kind: 'boolean', value: false }, expectedVersion: 2 },
      ]),
    ).resolves.toMatchObject({ status: 'ok' });
    expect(admin.putSetting).toHaveBeenCalledWith(expect.anything(), BLIND, false, 2);
  });

  it('lets this page write only its two keys, and only the outbound messages page write the vendor switches', () => {
    const cardKeys = CARD_KEYS as Readonly<Record<string, readonly string[]>>;
    expect(cardKeys['inventory-rules']).toEqual([AMOUNT, BLIND]);
    expect(cardKeys.purchasing).toEqual(
      expect.arrayContaining([
        'procurement.min_quotes.exempt_below_npr',
        'procurement.match.tax_npr',
        'procurement.po_default_terms',
        'procurement.po_ack_reminder_days',
      ]),
    );
    for (const [section, keys] of Object.entries(cardKeys)) {
      if (section === 'outbound-messages') continue;
      expect(keys).not.toContain('outbound.vendor_emails');
      expect(keys).not.toContain('outbound.vendor_payment_status');
    }
  });
});
