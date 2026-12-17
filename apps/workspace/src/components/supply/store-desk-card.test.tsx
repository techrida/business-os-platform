import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OverviewCardProps } from '@/app/(app)/_overview/types';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const api = vi.hoisted(() => ({ getStoreDesk: vi.fn() }));
vi.mock('@/lib/api-inventory-reports', () => ({ getStoreDesk: api.getStoreDesk }));

const { StoreDeskCard } = await import('./store-desk-card');
const session = { accessToken: 't', orgKind: 'staff', roles: ['warehouse'] } as Session;
const props = (permission: boolean): OverviewCardProps => ({
  session,
  can: (name) => name === 'inventory.report.read' && permission,
});
const render = async (permission: boolean) =>
  renderToStaticMarkup((await StoreDeskCard(props(permission))) as ReactElement);
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[\s\u00a0\u202f]+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  api.getStoreDesk.mockResolvedValue({
    receiptsToConfirm: 2,
    deliveriesToDispatchToday: 1,
    deliveriesHeld: 3,
    itemsBelowReorder: 4,
    countsDue: 5,
  });
});

describe('the Store desk card', () => {
  it('shows its five counts and the reports link only for readers', async () => {
    const html = await render(true);
    const text = visible(html);
    expect(text).toContain('Store desk');
    for (const [label, count] of [
      ['Receipts to confirm', 2],
      ['Deliveries to dispatch today', 1],
      ['Deliveries on hold', 3],
      ['Items below minimum', 4],
      ['Counts due', 5],
    ]) {
      expect(text).toContain(`${label} ${count}`);
    }
    expect(html).toContain('href="/inventory/reports"');
    expect(text).toContain('Inventory reports');

    const withoutReportGrant = await render(false);
    expect(withoutReportGrant).not.toContain('href="/inventory/reports"');
  });

  it('hides itself when the counts cannot be read', async () => {
    api.getStoreDesk.mockRejectedValue(new Error('unavailable'));
    expect(await StoreDeskCard(props(true))).toBeNull();
  });
});
