import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleView } from '@/components/portal/quotation-fixtures';

const m = vi.hoisted(() => ({ getPortalQuotation: vi.fn(), getMe: vi.fn(), getSession: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getPortalQuotation: m.getPortalQuotation,
  getMe: m.getMe,
}));
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  getSession: m.getSession,
}));
vi.mock('./actions', () => ({ acceptAction: vi.fn(), rejectAction: vi.fn() }));

const { default: QuotationPage } = await import('./page');

const VIEW = sampleView({ status: 'sent', validUntil: '2099-12-31' });
const NOTICE = 'cannot accept or reject it';
const grant = (permission: string) => ({ permission, scope: 'customer_org' });

async function render(): Promise<string> {
  return renderToStaticMarkup(
    (await QuotationPage({
      params: Promise.resolve({ id: VIEW.id }),
      searchParams: Promise.resolve({}),
    })) as ReactElement,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  m.getSession.mockResolvedValue({ accessToken: 't', orgKind: 'customer', roles: [] });
  m.getPortalQuotation.mockResolvedValue(VIEW);
});

describe('portal quotation page', () => {
  it('explains instead of offering Accept and Reject without portal.quotation.respond', async () => {
    m.getMe.mockResolvedValue({ permissions: [grant('portal.quotation.read')] });
    expect(await render()).toContain(NOTICE);

    m.getMe.mockResolvedValue({
      permissions: [grant('portal.quotation.read'), grant('portal.quotation.respond')],
    });
    expect(await render()).not.toContain(NOTICE);
  });
});
