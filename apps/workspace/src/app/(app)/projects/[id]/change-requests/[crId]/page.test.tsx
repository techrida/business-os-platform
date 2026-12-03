// @vitest-environment jsdom
import { mountForm } from '@/test/form-interactions';
import type { ChangeRequestDto } from '@bos/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DetailPage from './page';

const mocks = vi.hoisted(() => ({
  detail: vi.fn(),
  project: vi.fn(),
  scope: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('../actions', () => ({ writeChangeRequest: vi.fn() }));
vi.mock('@/lib/api-cr-uat', () => ({ getChangeRequest: mocks.detail }));
vi.mock('@/lib/api-projects', () => ({ getProject: mocks.project }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/grants', () => ({
  getGrants: vi.fn().mockResolvedValue(new Map()),
  grantScope: mocks.scope,
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: vi.fn().mockResolvedValue(null) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  notFound: vi.fn(),
}));
vi.mock('@/lib/api-pm', () => ({
  listPortalComments: vi.fn().mockResolvedValue({ items: [] }),
  getPmDocument: vi.fn(),
  latestPmFile: vi.fn(),
}));
vi.mock('@/lib/api-kernel', () => ({ getApprovalRequest: vi.fn() }));
vi.mock('@/lib/api-billing', () => ({ getSalesOrder: vi.fn() }));
vi.mock('@/components/p2/quotations/api', () => ({ listQuotations: vi.fn() }));
vi.mock('@/components/pm/pm-document-upload', () => ({ PmDocumentUpload: () => null }));

const projectId = '00000000-0000-4000-8000-000000000001';
const crId = '00000000-0000-4000-8000-000000000002';
const params = Promise.resolve({ id: projectId, crId });
const searchParams = Promise.resolve({});

const request = (status: ChangeRequestDto['status']): ChangeRequestDto => ({
  id: crId,
  projectId,
  number: 'CR-001',
  title: 'More reporting',
  description: 'Extra reports',
  reason: 'Customer asked',
  origin: 'staff',
  status,
  pricing: null,
  currency: null,
  amount: null,
  nprEquivalent: null,
  requiresSignedAddendum: false,
  signedAddendumDocumentId: null,
  scopeImpact: null,
  effortHours: null,
  timelineImpactDays: null,
  budgetImpact: null,
  approvalRequestId: null,
  revisedQuotationId: null,
  customerDecision: null,
  customerDecidedAt: null,
  documentIds: [],
  version: 1,
  requestedByUserId: 'person',
  createdAt: '2026-11-30T00:00:00Z',
});

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  mocks.project.mockResolvedValue({ id: projectId, projectManagerUserId: 'pm', status: 'active' });
  mocks.scope.mockImplementation((_grants: unknown, permission: string) =>
    permission === 'change_request.assess' ? 'all' : undefined,
  );
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function heading(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('h3, h4')].find(
    (h) => h.textContent?.trim() === text,
  );
  if (!found) throw new Error(`No heading ${text}`);
  return found;
}

const follows = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('change request detail layout', () => {
  it('puts the assessment form above the description and attachments for an assessor', async () => {
    mocks.detail.mockResolvedValue(request('assessing'));
    mounted = await mountForm(await DetailPage({ params, searchParams }));
    const form = document.querySelector('form');
    expect(form).not.toBeNull();
    expect(follows(form!, heading('Request details'))).toBe(true);
    expect(follows(form!, heading('Attachments'))).toBe(true);
  });

  it('keeps the read-only assessment after the request details for everyone else', async () => {
    mocks.scope.mockReturnValue(undefined);
    mocks.detail.mockResolvedValue(request('assessing'));
    mounted = await mountForm(await DetailPage({ params, searchParams }));
    expect(document.querySelector('form')).toBeNull();
    expect(follows(heading('Request details'), heading('Impact assessment'))).toBe(true);
  });
});
