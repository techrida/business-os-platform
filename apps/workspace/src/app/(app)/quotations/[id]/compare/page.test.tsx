// @vitest-environment jsdom
import { QuotationDetailSchema, type QuotationDetail } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { version, ID } from '@/components/p2/quotations/contents.fixture';
import { ApiError } from '@/lib/api';
import CompareRevisionsPage from './page';
import { pickRevisions } from './_components/revision-picker';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  getQuotation: vi.fn(),
  compareQuotation: vi.fn(),
  requireStaffSession: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));
vi.mock('@/components/p2/quotations/api', () => ({
  getQuotation: mocks.getQuotation,
  compareQuotation: mocks.compareQuotation,
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/lib/display-settings', () => ({
  getNumberSystems: () =>
    Promise.resolve({
      NPR: 'international',
      INR: 'international',
      USD: 'international',
    }),
  getDateFormat: () => Promise.resolve('ad'),
}));
const V1 = '22222222-2222-4222-8222-222222222221';
const V2 = '22222222-2222-4222-8222-222222222222';
const V3 = '22222222-2222-4222-8222-222222222223';
function detail(count = 3): QuotationDetail {
  const versions = [
    version({ id: V1, revisionNo: 1 }),
    version({ id: V2, revisionNo: 2, supersedesVersionId: V1 }),
    version({ id: V3, revisionNo: 3, supersedesVersionId: V2 }),
  ].slice(0, count);
  return QuotationDetailSchema.parse({
    quotation: {
      id: ID,
      number: 'QT-42',
      customerId: ID,
      opportunityId: ID,
      currentVersionId: versions.at(-1)!.id,
      ownerUserId: null,
      status: 'draft',
      version: 1,
      createdAt: '2026-11-01T08:00:00.000Z',
      updatedAt: '2026-11-01T08:00:00.000Z',
    },
    versions,
    customerName: 'Example Customer',
    contacts: [],
    statusHistory: [],
    capabilities: { canEdit: false, canRevise: false },
  });
}
async function render(from?: string | string[], to?: string | string[], id = ID) {
  return renderToStaticMarkup(
    await CompareRevisionsPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({
        ...(from === undefined ? {} : { from }),
        ...(to === undefined ? {} : { to }),
      }),
    }),
  );
}
beforeEach(() => {
  mocks.getQuotation.mockReset().mockResolvedValue(detail());
  mocks.compareQuotation.mockReset().mockResolvedValue({
    quotationId: ID,
    from: { versionId: V2, revisionNo: 2, status: 'superseded' },
    to: { versionId: V3, revisionNo: 3, status: 'draft' },
    lines: [],
    totals: [],
    terms: [],
    schedule: [],
  });
  mocks.requireStaffSession.mockReset().mockResolvedValue({});
  mocks.notFound.mockClear();
});
describe('compare page', () => {
  it('picks the two revisions', () => {
    const d = detail();
    expect(pickRevisions(d, undefined, undefined)).toMatchObject({
      from: { id: V2 },
      to: { id: V3 },
    });
    expect(pickRevisions(d, V1, V3)).toMatchObject({ from: { id: V1 }, to: { id: V3 } });
    expect(pickRevisions(d, V1, V1)).toMatchObject({ from: { id: V2 }, to: { id: V3 } });
    expect(pickRevisions(d, ID, V3)).toMatchObject({ from: { id: V2 }, to: { id: V3 } });
    expect(pickRevisions(detail(1), undefined, undefined)).toBeNull();
    const fallback = {
      ...d,
      versions: d.versions.map((v) => ({ ...v, supersedesVersionId: null })),
    };
    expect(pickRevisions(fallback, undefined, undefined)).toMatchObject({
      from: { id: V2 },
      to: { id: V3 },
    });
    expect(pickRevisions(d, V3, V1)).toMatchObject({ from: { id: V3 }, to: { id: V1 } });
  });
  it('shows the single revision state or the revision picker', async () => {
    mocks.getQuotation.mockResolvedValue(detail(1));
    expect(await render()).toContain(
      'This quotation has only one revision, so there is nothing to compare.',
    );
    expect(mocks.compareQuotation).not.toHaveBeenCalled();
    mocks.getQuotation.mockResolvedValue(detail(2));
    const html = await render();
    for (const label of [
      'Compare revisions',
      'From revision',
      'To revision',
      'Back to the quotation',
    ])
      expect(html).toContain(label);
    expect(html).toContain('method="get"');
    expect(html).toContain('noValidate=""');
  });
  it('uses the first repeated query value and shows comparison errors beneath the picker', async () => {
    mocks.compareQuotation.mockRejectedValue(new ApiError(503, 'unavailable'));
    const html = await render([V1, V2], V3);
    expect(mocks.compareQuotation).toHaveBeenCalledWith({}, ID, V1, V3);
    expect(html).toContain('From revision');
    expect(html).toContain('role="alert"');
  });
  it('handles bad ids, missing quotations and denied or failed reads', async () => {
    await expect(render(undefined, undefined, 'bad')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.getQuotation).not.toHaveBeenCalled();
    mocks.getQuotation.mockRejectedValue(new ApiError(404, 'missing'));
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    mocks.getQuotation.mockRejectedValue(new ApiError(403, 'denied'));
    expect(await render()).toContain('Your roles do not include quotations');
    mocks.getQuotation.mockRejectedValue(new ApiError(500, 'failure'));
    expect(await render()).toContain('This quotation did not load');
  });
});
