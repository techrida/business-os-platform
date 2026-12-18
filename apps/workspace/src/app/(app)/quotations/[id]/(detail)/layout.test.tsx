import { existsSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import QuotationDetailLayout from './layout';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getQuotation: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/components/p2/quotations/api', () => ({ getQuotation: mocks.getQuotation }));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));

const MISSING_ID = '00000000-0000-4000-8000-000000000000';
const SESSION = { accessToken: 'tok', orgKind: 'staff', roles: ['founder'] };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(SESSION);
});

describe('QuotationDetailLayout', () => {
  it('calls notFound for a non-UUID id without calling the API', async () => {
    await expect(
      QuotationDetailLayout({
        params: Promise.resolve({ id: 'not-a-uuid' }),
        children: <div>page</div>,
      }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
    expect(mocks.getQuotation).not.toHaveBeenCalled();
  });

  it('calls notFound when the API answers 404 before the loading boundary streams', async () => {
    mocks.getQuotation.mockRejectedValue(new ApiError(404, 'not found', {}));
    await expect(
      QuotationDetailLayout({
        params: Promise.resolve({ id: MISSING_ID }),
        children: <div>page</div>,
      }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it.each([403, 500])(
    'passes children through on HTTP %i so page.tsx renders its page-level alert',
    async (status) => {
      mocks.getQuotation.mockRejectedValue(new ApiError(status, 'error', {}));
      const child = <div>page</div>;
      const result = await QuotationDetailLayout({
        params: Promise.resolve({ id: MISSING_ID }),
        children: child,
      });
      expect(result).toBe(child);
      expect(mocks.notFound).not.toHaveBeenCalled();
    },
  );

  it('passes children through when the quotation exists', async () => {
    mocks.getQuotation.mockResolvedValue({ quotation: { id: MISSING_ID }, versions: [] });
    const child = <div>page</div>;
    const result = await QuotationDetailLayout({
      params: Promise.resolve({ id: MISSING_ID }),
      children: child,
    });
    expect(result).toBe(child);
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  it('keeps no ancestor loading.tsx that would flush HTTP 200 ahead of 404 detail routes', () => {
    const appGroup = path.resolve(__dirname, '../../..');
    expect(existsSync(path.join(appGroup, 'loading.tsx'))).toBe(false);
    expect(existsSync(path.join(appGroup, 'customers/loading.tsx'))).toBe(false);
    expect(existsSync(path.join(appGroup, 'customers/[id]/loading.tsx'))).toBe(false);
  });
});
