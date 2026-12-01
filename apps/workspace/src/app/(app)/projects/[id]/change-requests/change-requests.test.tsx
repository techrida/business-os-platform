// @vitest-environment jsdom
import { click, fill, mountForm } from '@/test/form-interactions';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeRequestDto } from '@bos/contracts';
import { AssessmentForm } from './_components/assessment-form';
import { SubmitDialog } from './_components/request-dialogs';
import { ChangeRequestList } from './_components/change-request-list';
import Page from './page';
import { ApiError } from '@/lib/api';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  list: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('./actions', () => ({ writeChangeRequest: mocks.save }));
vi.mock('@/lib/api-cr-uat', () => ({ listChangeRequests: mocks.list }));
vi.mock('@/lib/api-projects', () => ({ getProject: vi.fn().mockResolvedValue({ id: 'project' }) }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/grants', () => ({
  getGrants: vi.fn().mockResolvedValue(new Map()),
  grantScope: vi.fn(),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: vi.fn().mockResolvedValue(null) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
  notFound: vi.fn(),
}));
vi.mock('@/components/pm/pm-document-upload', () => ({ PmDocumentUpload: () => null }));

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
  customerDecision: null,
  customerDecidedAt: null,
  documentIds: [],
  version: 1,
  requestedByUserId: 'person',
  createdAt: '2026-11-30T00:00:00Z',
} satisfies ChangeRequestDto;

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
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
    await render(<AssessmentForm request={{ ...cr, pricing: 'priced' }} canReadCost={false} />);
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
  it('saves a valid signed NPR assessment, with hidden costs set to null', async () => {
    mocks.save.mockResolvedValueOnce({ id: 'cr' });
    await render(
      <AssessmentForm request={{ ...filled('100000'), currency: 'NPR' }} canReadCost={false} />,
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
      expect.objectContaining({
        amount: '-150000',
        nprEquivalent: '-150000',
        internalCostImpactNpr: null,
        marginImpactPct: null,
      }),
    );
  });
  it.each([
    ['150000', true],
    ['-150000', true],
    ['100000', false],
  ] as const)('shows threshold notice and requires upload for %s', async (amount, required) => {
    const request = filled(amount);
    await render(
      <>
        <AssessmentForm request={request} canReadCost={false} />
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
  it('hides internal cost and margin without permission', async () => {
    await render(<AssessmentForm request={cr} canReadCost={false} />);
    expect(field('Internal cost impact (NPR)')).toBeFalsy();
    expect(field('Margin impact (%)')).toBeFalsy();
    await mounted.unmount();
    await render(<AssessmentForm request={cr} canReadCost />);
    expect(field('Internal cost impact (NPR)')).toBeTruthy();
    expect(field('Margin impact (%)')).toBeTruthy();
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
