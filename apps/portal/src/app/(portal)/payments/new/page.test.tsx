import { defaultPortalDisplay } from '@bos/contracts';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { callOf, json, session, stubPortalEnv } from '@/lib/billing-test-support';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { default: NewPaymentPage } = await import('./page');
const { PaymentForm } = await import('../_components/payment-form');

const fetchMock = vi.fn<typeof fetch>();

/** The props the page hands the form, found in the element tree it returns. */
function formProps(node: ReactNode): Parameters<typeof PaymentForm>[0] | undefined {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = formProps(child);
      if (found) return found;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const el = node as ReactElement<{ children?: ReactNode }>;
  if (el.type === PaymentForm) return el.props as unknown as Parameters<typeof PaymentForm>[0];
  return formProps(el.props.children);
}

const page = () => NewPaymentPage({ searchParams: Promise.resolve({}) });

beforeEach(() => {
  stubPortalEnv();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  getSession.mockReset();
  getSession.mockResolvedValue(session);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('NewPaymentPage', () => {
  it("hands the form the company's enabled currencies from the portal display read", async () => {
    // A fresh body per call: the page also reads /v1/me, which consumes the response it is given.
    fetchMock.mockImplementation(() =>
      Promise.resolve(json({ ...defaultPortalDisplay(), enabledCurrencies: ['NPR', 'USD'] })),
    );
    const props = formProps(await page());
    // The page also reads the customer's open invoices (C18), so the display read is not the last call.
    expect(fetchMock.mock.calls.map((_, i) => callOf(fetchMock, i).url)).toContain(
      'http://api:3001/v1/portal/display',
    );
    expect(props?.enabledCurrencies).toEqual(['NPR', 'USD']);
    expect(props?.defaultCurrency).toBe('NPR');
  });

  it('falls back to the default list when the display read fails', async () => {
    fetchMock.mockResolvedValue(new Response('down', { status: 503 }));
    const props = formProps(await page());
    expect(props?.enabledCurrencies).toEqual(['NPR', 'INR', 'USD']);
  });

  it('shows a notice and no form without portal.payment.submit', async () => {
    fetchMock.mockImplementation((url) =>
      Promise.resolve(
        (url instanceof Request ? url.url : url.toString()).endsWith('/v1/me')
          ? json({
              userId: 'user-1',
              tenantId: '00000000-0000-4000-8000-000000000001',
              organizationId: session.orgId,
              orgKind: 'customer',
              partyId: session.partyId,
              roles: [],
              correlationId: 'corr-0001',
              permissions: [],
            })
          : json(defaultPortalDisplay()),
      ),
    );
    const out = await page();
    expect(formProps(out)).toBeUndefined();
    expect(renderToStaticMarkup(out as ReactElement)).toContain('cannot submit one');
  });
});
