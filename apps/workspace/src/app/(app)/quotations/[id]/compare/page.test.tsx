import { QuotationDetailSchema, type QuotationDetail, type QuotationVersionDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { version } from '@/components/p2/quotations/contents.fixture';

import CompareRevisionsPage, { pickRevisions } from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getQuotation: vi.fn(),
  compareQuotation: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  getSession: vi.fn(),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/components/p2/quotations/api', () => ({
  getQuotation: mocks.getQuotation,
  compareQuotation: mocks.compareQuotation,
}));
vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
  redirect: vi.fn(),
}));
// No session means the tenant's default display settings, which the page does not otherwise touch.
vi.mock('@/lib/session', async (original) => ({
  ...(await original<typeof import('@/lib/session')>()),
  getSession: mocks.getSession,
}));

const ID = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const V1 = '22222222-2222-4222-8222-222222222221';
const V2 = '22222222-2222-4222-8222-222222222222';
const V3 = '22222222-2222-4222-8222-222222222223';
const OTHER = '44444444-4444-4444-8444-444444444444';
const WHEN = '2026-11-08T05:45:00.000Z';

function revision(
  id: string,
  revisionNo: number,
  supersedesVersionId: string | null,
): QuotationVersionDto {
  return version({
    id,
    revisionNo,
    supersedesVersionId,
    quotationId: ID,
    status: revisionNo === 3 ? 'sent' : 'superseded',
  });
}

function detail(versions: QuotationVersionDto[]): QuotationDetail {
  return QuotationDetailSchema.parse({
    quotation: {
      id: ID,
      number: 'QT-2082-0042',
      customerId: CUSTOMER,
      opportunityId: CUSTOMER,
      currentVersionId: versions[versions.length - 1]!.id,
      ownerUserId: null,
      status: 'sent',
      version: 1,
      createdAt: WHEN,
      updatedAt: WHEN,
    },
    versions,
    statusHistory: [],
    customerName: 'Big Kahuna Burger Ltd.',
    contacts: [],
    capabilities: { canEdit: false, canRevise: false },
  });
}

const three = detail([
  revision(V1, 1, null),
  revision(V2, 2, V1),
  revision(V3, 3, V2),
]);

const sameResult = {
  quotationId: ID,
  from: { versionId: V1, revisionNo: 1, status: 'superseded' },
  to: { versionId: V2, revisionNo: 2, status: 'sent' },
  lines: [],
  totals: [],
  terms: [],
  schedule: [],
};

async function render(
  id: string = ID,
  query?: { from?: string; to?: string },
): Promise<string> {
  return renderToStaticMarkup(
    await CompareRevisionsPage({
      params: Promise.resolve({ id }),
      ...(query === undefined ? {} : { searchParams: Promise.resolve(query) }),
    }),
  );
}

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 'tok', roles: ['sales'] });
  mocks.getQuotation.mockReset().mockResolvedValue(three);
  mocks.compareQuotation.mockReset().mockResolvedValue(sameResult);
  mocks.notFound.mockClear();
  mocks.getSession.mockReset().mockResolvedValue(null);
});

describe('pickRevisions', () => {
  it('picks the two revisions', () => {
    expect(pickRevisions(three, undefined, undefined)).toMatchObject({
      from: { revisionNo: 2 },
      to: { revisionNo: 3 },
    });
    expect(pickRevisions(three, V1, V3)).toMatchObject({
      from: { revisionNo: 1 },
      to: { revisionNo: 3 },
    });
    expect(pickRevisions(three, V1, V1)).toMatchObject({
      from: { revisionNo: 2 },
      to: { revisionNo: 3 },
    });
    expect(pickRevisions(three, OTHER, V3)).toMatchObject({
      from: { revisionNo: 2 },
      to: { revisionNo: 3 },
    });
    expect(pickRevisions(detail([revision(V1, 1, null)]), undefined, undefined)).toBeNull();
  });
});

describe('CompareRevisionsPage', () => {
  it('shows the one-revision notice and the pickers with two revisions', async () => {
    mocks.getQuotation.mockResolvedValue(detail([revision(V1, 1, null)]));
    expect(await render()).toContain(
      'This quotation has only one revision, so there is nothing to compare.',
    );

    mocks.getQuotation.mockResolvedValue(detail([revision(V1, 1, null), revision(V2, 2, V1)]));
    const html = await render();
    expect(html).toContain('Compare revisions');
    expect(html).toContain('From revision');
    expect(html).toContain('To revision');
  });
});
