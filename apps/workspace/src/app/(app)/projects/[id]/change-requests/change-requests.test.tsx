// @vitest-environment jsdom
import { click, fill, mountForm } from '@/test/form-interactions';
import { act, isValidElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestDto } from '@bos/contracts';
import { AssessmentForm } from './_components/assessment-form';
import { CreateDialog, SubmitDialog } from './_components/request-dialogs';
import { ChangeRequestList } from './_components/change-request-list';
import Page from './page';
import DetailPage from './[crId]/page';
import { ApiError } from '@/lib/api';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  list: vi.fn(),
  detail: vi.fn(),
  project: vi.fn(),
  me: vi.fn(),
  scope: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  upload: vi.fn(),
  approval: vi.fn(),
  document: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./actions', () => ({ writeChangeRequest: mocks.save }));
vi.mock('@/lib/api-cr-uat', () => ({
  listChangeRequests: mocks.list,
  getChangeRequest: mocks.detail,
}));
vi.mock('@/lib/api-projects', () => ({ getProject: mocks.project }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/grants', () => ({
  getGrants: vi.fn().mockResolvedValue(new Map()),
  grantScope: mocks.scope,
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: mocks.me }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
  notFound: vi.fn(),
}));
vi.mock('@/lib/api-pm', () => ({
  listPortalComments: vi.fn().mockResolvedValue({ items: [] }),
  getPmDocument: mocks.document,
  latestPmFile: vi.fn(),
}));
vi.mock('@/lib/api-kernel', () => ({ getApprovalRequest: mocks.approval }));
vi.mock('@/lib/api-billing', () => ({ getSalesOrder: vi.fn() }));
vi.mock('@/components/p2/quotations/api', () => ({ listQuotations: vi.fn() }));
vi.mock('@/components/pm/pm-document-upload', () => ({
  PmDocumentUpload: (props: { onUploadingChange?: (uploading: boolean) => void }) => {
    mocks.upload(props);
    return null;
  },
}));

const cr = {
  id: 'cr',
  projectId: 'project',
  number: 'CR-001',
  title: 'More reporting',
  description: 'Extra reports',
  reason: 'Customer asked',
  origin: 'staff',
  status: 'submitted',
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
} satisfies ChangeRequestDto;

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  mocks.project.mockResolvedValue({ id: 'project' });
  mocks.me.mockResolvedValue(null);
  mocks.scope.mockReset();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});
async function render(node: ReactNode) {
  mounted = await mountForm(node);
}
function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent?.trim() === label,
  )!;
}
function field(label: string) {
  const named = [...document.querySelectorAll('label')].find(
    (l) => l.textContent?.trim() === label,
  );
  return named && document.getElementById(named.htmlFor);
}
function filled(amount: string): ChangeRequestDto {
  return {
    ...cr,
    status: 'assessing',
    scopeImpact: 'Reports',
    effortHours: '5',
    timelineImpactDays: 0,
    budgetImpact: 'None',
    pricing: 'priced',
    currency: 'USD',
    amount,
    nprEquivalent: amount,
  };
}
describe('change request workflow', () => {
  it('disables save and shows every missing mandatory field, including priced fields', async () => {
    await render(
      <AssessmentForm request={{ ...cr, pricing: 'priced' }} canReadCost={false} canReadBudget />,
    );
    expect(button('Save assessment').disabled).toBe(true);
    for (const label of [
      'Scope impact',
      'Effort (hours)',
      'Timeline impact (days)',
      'Budget impact',
      'Currency',
      'Amount',
      'NPR equivalent',
    ]) {
      expect(field(label)?.getAttribute('aria-invalid'), label).toBe('true');
    }
    expect(document.body.textContent?.match(/Required\./g)).toHaveLength(7);
    await click(button('Save assessment'));
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('saves a valid signed NPR assessment without the hidden cost fields', async () => {
    mocks.save.mockResolvedValueOnce({ id: 'cr' });
    await render(
      <AssessmentForm
        request={{ ...filled('100000'), currency: 'NPR' }}
        canReadCost={false}
        canReadBudget
      />,
    );
    await fill(field('Amount')!, '-150000');
    expect((field('Amount') as HTMLInputElement).value).toBe('-1,50,000');
    expect((field('NPR equivalent') as HTMLInputElement).value).toBe('-1,50,000');
    expect(button('Save assessment').disabled).toBe(false);
    await click(button('Save assessment'));
    expect(mocks.save).toHaveBeenCalledWith(
      'project',
      'assess',
      'cr',
      expect.objectContaining({ amount: '-150000', nprEquivalent: '-150000' }),
    );
    const sent = mocks.save.mock.calls[0]![3] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('internalCostImpactNpr');
    expect(sent).not.toHaveProperty('marginImpactPct');
    expect(sent).not.toHaveProperty('revisedQuotationId');
  });
  it.each([
    ['150000', true],
    ['-150000', true],
    ['100000', false],
  ] as const)('shows threshold notice and requires upload for %s', async (amount, required) => {
    const request = filled(amount);
    await render(
      <>
        <AssessmentForm request={request} canReadCost={false} canReadBudget />
        <SubmitDialog request={request} />
      </>,
    );
    expect(
      document.body.textContent?.includes(
        'Signed addendum needed: the change is above NPR 100,000',
      ),
    ).toBe(required);
    await click(button('Submit for approval'));
    expect(document.body.textContent?.includes('Signed addendum document')).toBe(required);
    expect(button('Confirm submission').disabled).toBe(required);
  });
  it('keeps the stored revised quotation unless the assessor changes it', async () => {
    mocks.save.mockResolvedValue({ id: 'cr' });
    const quotations = [
      { id: 'q1', label: 'QT-001' },
      { id: 'q2', label: 'QT-002' },
    ];
    const request = { ...filled('1000'), currency: 'NPR' as const, revisedQuotationId: 'q1' };
    await render(
      <AssessmentForm
        request={request}
        canReadCost={false}
        canReadBudget
        quotations={quotations}
      />,
    );
    expect((field('Revised quotation') as HTMLInputElement).value).toBe('QT-001');
    await click(button('Save assessment'));
    expect(mocks.save.mock.calls[0]![3]).not.toHaveProperty('revisedQuotationId');
    await fill(field('Revised quotation')!, '');
    await click(button('Save assessment'));
    expect(mocks.save.mock.calls[1]![3]).toHaveProperty('revisedQuotationId', null);
  });
  it('shows the margin impact read-only and does not send it', async () => {
    mocks.save.mockResolvedValueOnce({ id: 'cr' });
    const request = {
      ...filled('100.00'),
      internalCostImpactNpr: '50.00',
      marginImpactPct: '12.5000',
    };
    await render(<AssessmentForm request={request} canReadCost canReadBudget />);
    const margin = field('Margin impact') as HTMLInputElement;
    expect(margin.value).toBe('12.5000 %');
    expect(margin.readOnly).toBe(true);
    expect(button('Save assessment').disabled).toBe(false);
    await click(button('Save assessment'));
    const sent = mocks.save.mock.calls[0]![3] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('marginImpactPct');
    expect(sent).toHaveProperty('internalCostImpactNpr', '50.00');
  });
  it('hides internal cost and margin without permission', async () => {
    await render(<AssessmentForm request={cr} canReadCost={false} canReadBudget />);
    expect(field('Internal cost impact (NPR)')).toBeFalsy();
    expect(field('Margin impact')).toBeFalsy();
    await mounted.unmount();
    await render(<AssessmentForm request={cr} canReadCost canReadBudget />);
    expect(field('Internal cost impact (NPR)')).toBeTruthy();
    expect(field('Margin impact')).toBeTruthy();
  });
  it('reads and writes the status list in the URL', async () => {
    history.replaceState(null, '', '/projects/project/change-requests?status=submitted');
    await render(
      <ChangeRequestList
        projectId="project"
        requests={[cr, { ...cr, id: 'other', title: 'Finished', status: 'applied' }]}
        canCreate={false}
        canUpload={false}
        initialStatuses={['submitted']}
      />,
    );
    expect(document.body.textContent).toContain('More reporting');
    expect(document.body.textContent).not.toContain('Finished');
    await click(button('Submitted'));
    await click(
      [...document.querySelectorAll('[role="option"]')].find(
        (o) => o.textContent?.trim() === 'Applied',
      )!,
    );
    expect(new URLSearchParams(location.search).getAll('status')).toEqual(['submitted', 'applied']);
    expect(document.body.textContent).toContain('Finished');
  });
  it('renders the inline access alert on a forbidden list', async () => {
    mocks.list.mockRejectedValueOnce(new ApiError(403, 'Forbidden'));
    await render(
      await Page({
        params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      'You do not have access to change requests on this project.',
    );
  });
});

const projectId = '00000000-0000-4000-8000-000000000001';
const crId = '00000000-0000-4000-8000-000000000002';
const privateBudget = 'Confidential budget adjustment';
const params = Promise.resolve({ id: projectId, crId });
const searchParams = Promise.resolve({});
function setupDetail(status: ChangeRequestDto['status']) {
  const request = { ...filled('1000'), id: crId, projectId, status, budgetImpact: privateBudget };
  mocks.project.mockResolvedValue({
    id: projectId,
    projectManagerUserId: 'manager',
    salesOrderId: 'order',
    status: 'active',
  });
  mocks.list.mockResolvedValue([request]);
  mocks.detail.mockResolvedValue(request);
}

function serializedProps(node: ReactNode) {
  return JSON.stringify(node, (_key, value: unknown) =>
    typeof value === 'object' && value !== null && isValidElement(value) ? value.props : value,
  );
}

describe('Budget grant confidentiality', () => {
  it.each([undefined, 'own'])(
    'does not serialize budget on list with non-reaching scope %s',
    async (scope) => {
      setupDetail('assessing');
      mocks.me.mockResolvedValue({ id: 'other-user' });
      mocks.scope.mockImplementation((_grants, permission) =>
        permission === 'project.budget.read'
          ? scope
          : permission === 'change_request.submit'
            ? 'all'
            : undefined,
      );
      const list = await Page({ params, searchParams });
      expect(serializedProps(list)).not.toContain(privateBudget);
      expect(serializedProps(list)).not.toContain('"budgetImpact"');
      await render(list);
      expect(document.body.textContent).not.toContain(privateBudget);
    },
  );
  it.each([undefined, 'own'])(
    'does not serialize or render budget on the detail with non-reaching scope %s',
    async (scope) => {
      setupDetail('assessing');
      mocks.me.mockResolvedValue({ id: 'other-user' });
      mocks.scope.mockImplementation((_grants, permission) =>
        permission === 'project.budget.read'
          ? scope
          : permission === 'change_request.submit'
            ? 'all'
            : undefined,
      );
      const detail = await DetailPage({ params, searchParams });
      expect(serializedProps(detail)).not.toContain(privateBudget);
      expect(serializedProps(detail)).not.toContain('"budgetImpact"');
      await render(detail);
      expect(document.body.textContent).not.toContain(privateBudget);
      expect(document.body.textContent).not.toContain('Budget impact');
    },
  );
  it('requires assessors without budget read to re-enter the hidden value', async () => {
    setupDetail('assessing');
    mocks.scope.mockImplementation((_grants, permission) =>
      permission === 'change_request.assess' ? 'all' : undefined,
    );
    const detail = await DetailPage({ params, searchParams });
    expect(serializedProps(detail)).not.toContain(privateBudget);
    expect(serializedProps(detail)).not.toContain('"budgetImpact"');
    await render(detail);
    expect((field('Budget impact') as HTMLTextAreaElement).value).toBe('');
    expect(document.body.textContent).toContain(
      'You cannot see the current budget impact; enter it again to save.',
    );
    expect(button('Save assessment').disabled).toBe(true);
  });
  it.each(['all', 'own'])(
    'shows budget to a permitted project manager with %s scope',
    async (scope) => {
      setupDetail('assessing');
      mocks.me.mockResolvedValue({ id: 'manager' });
      mocks.scope.mockImplementation((_grants, permission) =>
        permission === 'project.budget.read' ? scope : undefined,
      );
      await render(await DetailPage({ params, searchParams }));
      expect(document.body.textContent).toContain(privateBudget);
    },
  );
});

describe('Create request retry key', () => {
  it('reuses the key for a retry and replaces it when reopened or created', async () => {
    mocks.save.mockResolvedValue({ error: 'Try again' });
    await render(<CreateDialog projectId={projectId} canUpload={false} />);
    async function enterFields() {
      await fill(field('Title')!, 'Extra reports');
      for (const label of ['Description', 'Reason']) {
        const textarea = field(label)!;
        await act(() => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
            textarea,
            'Customer asked',
          );
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          return Promise.resolve();
        });
      }
    }
    await click(button('New change request'));
    await enterFields();
    await click(button('Create request'));
    await click(button('Create request'));
    const key: unknown = mocks.save.mock.calls[0]?.[4];
    expect(key).toMatch(/^[0-9a-f-]{36}$/i);
    expect(mocks.save.mock.calls[1]?.[4]).toBe(key);
    await click(button('Cancel'));
    await click(button('New change request'));
    await enterFields();
    mocks.save.mockResolvedValueOnce({ id: crId });
    await click(button('Create request'));
    const reopened: unknown = mocks.save.mock.calls[2]?.[4];
    expect(reopened).toMatch(/^[0-9a-f-]{36}$/i);
    expect(reopened).not.toBe(key);
    await click(button('New change request'));
    await enterFields();
    await click(button('Create request'));
    expect(mocks.save).toHaveBeenCalledTimes(4);
    expect(mocks.save.mock.calls[3]?.[4]).toMatch(/^[0-9a-f-]{36}$/i);
    expect(mocks.save.mock.calls[3]?.[4]).not.toBe(reopened);
  });
});

describe('Change request attachments', () => {
  it('keeps Create request disabled while an attachment uploads', async () => {
    await render(<CreateDialog projectId={projectId} canUpload />);
    await click(button('New change request'));
    await fill(field('Title')!, 'Extra reports');
    for (const label of ['Description', 'Reason']) {
      const textarea = field(label)!;
      await act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          textarea,
          'Customer asked',
        );
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return Promise.resolve();
      });
    }
    expect(button('Create request').disabled).toBe(false);
    const props = () =>
      mocks.upload.mock.lastCall?.[0] as { onUploadingChange?: (uploading: boolean) => void };
    await act(() => Promise.resolve(props().onUploadingChange?.(true)));
    expect(button('Create request').disabled).toBe(true);
    await act(() => Promise.resolve(props().onUploadingChange?.(false)));
    expect(button('Create request').disabled).toBe(false);
  });
});

describe('Sales order amendment link', () => {
  it.each([false, true])('only links the sales order when allowed: %s', async (allowed) => {
    setupDetail('applied');
    mocks.scope.mockImplementation((_grants, permission) =>
      allowed && permission === 'sales_order.read' ? 'all' : undefined,
    );
    await render(await DetailPage({ params, searchParams }));
    const link = [...document.querySelectorAll('a')].find(
      (a) => a.textContent === 'View sales order amendment',
    );
    expect(Boolean(link)).toBe(allowed);
  });
});

describe('Change request detail', () => {
  it('shows a missing attachment as unavailable instead of failing the page', async () => {
    setupDetail('assessing');
    mocks.detail.mockResolvedValue({
      ...filled('1000'),
      id: crId,
      projectId,
      documentIds: ['gone'],
    });
    mocks.document.mockRejectedValue(new ApiError(404, 'Not found'));
    await render(await DetailPage({ params, searchParams }));
    expect(document.body.textContent).toContain('Attachment unavailable');
  });
  it('formats the amount with digit grouping', async () => {
    setupDetail('assessing');
    mocks.detail.mockResolvedValue({
      ...filled('1500000'),
      id: crId,
      projectId,
      status: 'approved',
    });
    await render(await DetailPage({ params, searchParams }));
    expect(document.body.textContent).toContain('1,500,000.00');
  });
  it('words each approver decision instead of the API verb', async () => {
    setupDetail('submitted');
    mocks.detail.mockResolvedValue({
      ...filled('1000'),
      id: crId,
      projectId,
      approvalRequestId: 'approval',
    });
    mocks.approval.mockResolvedValue({
      steps: [],
      people: [{ userId: 'boss', name: 'Dev Management' }],
      actions: [
        { action: 'return', actorUserId: 'boss', createdAt: '2026-12-01T05:00:00Z', comment: null },
      ],
    });
    await render(await DetailPage({ params, searchParams }));
    const history = document.body.textContent ?? '';
    expect(history).toContain('Returned');
    expect(history).not.toMatch(/· return ·/);
  });
});
