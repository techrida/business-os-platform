import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const api = vi.hoisted(() => ({ getSetupStatus: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-setup', () => api);

const { FinishSetupCard } = await import('./finish-setup-card');

const session = { roles: ['founder'] } as Session;
const can = () => true;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('FinishSetupCard', () => {
  it('renders nothing when the read fails', async () => {
    api.getSetupStatus.mockRejectedValue(new Error('403'));
    expect(await FinishSetupCard({ session, can })).toBeNull();
  });

  it('renders nothing when every step is done', async () => {
    api.getSetupStatus.mockResolvedValue({
      done: true,
      steps: [
        {
          key: 'company-profile',
          label: 'Company profile and logo',
          href: '/settings/company',
          done: true,
        },
        { key: 'tax-codes', label: 'Tax codes', href: '/settings/tax', done: true },
      ],
    });
    expect(await FinishSetupCard({ session, can })).toBeNull();
  });

  it('lists every step with its link and its state', async () => {
    api.getSetupStatus.mockResolvedValue({
      done: false,
      steps: [
        {
          key: 'company-profile',
          label: 'Company profile and logo',
          href: '/settings/company',
          done: true,
        },
        {
          key: 'warehouses',
          label: 'Warehouses',
          href: '/settings/inventory/warehouses',
          done: false,
        },
      ],
    });
    const element = await FinishSetupCard({ session, can });
    if (element === null) throw new Error('expected the card to render');
    const html = renderToStaticMarkup(element as ReactElement);
    expect(html).toContain('Finish setting up');
    expect(html).toContain('1 of 2 steps done.');
    expect(html).toContain('href="/settings/company"');
    expect(html).toContain('href="/settings/inventory/warehouses"');
    expect(html).toContain('Done');
    expect(html).toContain('To do');
    expect(html.indexOf('Company profile and logo')).toBeLessThan(html.indexOf('Warehouses'));
  });
});
