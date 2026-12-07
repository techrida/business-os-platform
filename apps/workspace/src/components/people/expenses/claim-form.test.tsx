// @vitest-environment jsdom
import type { ExpenseCategoryDto, ExpenseClaimDto } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm, settle } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({
  createClaimDraftAction: vi.fn(),
  saveClaimAction: vi.fn(),
  submitClaimAction: vi.fn(),
  cancelClaimAction: vi.fn(),
}));
vi.mock('@/app/(app)/expenses/actions', () => actions);
const resize = vi.hoisted(() => ({ shrinkImage: vi.fn() }));
vi.mock('@/components/ui/image-resize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/image-resize')>()),
  shrinkImage: resize.shrinkImage,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { ClaimForm } = await import('./claim-form');

const USER = '00000000-0000-4000-8000-0000000000a1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000e1';
const CLAIM = '00000000-0000-4000-8000-0000000000c1';
const LINE = '00000000-0000-4000-8000-0000000000b1';
const COST_CENTER = '00000000-0000-4000-8000-0000000000cc';
const CATEGORY = '00000000-0000-4000-8000-0000000000ca';
const ACCOUNT = '00000000-0000-4000-8000-0000000000ac';
const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const VERSION = '00000000-0000-4000-8000-0000000000d2';
const AT = '2026-12-07T06:00:00.000Z';

const category: ExpenseCategoryDto = {
  id: CATEGORY,
  name: 'Travel',
  expenseAccountId: ACCOUNT,
  receiptRequired: true,
  receiptExemptBelowNpr: null,
  status: 'active',
  createdBy: USER,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  expenseAccountName: 'Travel and transport',
};
const employee = { id: EMPLOYEE, employeeNo: 'D-001', displayName: 'Anita Break', userId: USER };
const draft: ExpenseClaimDto = {
  id: CLAIM,
  number: 'EXP-0001',
  employeeId: EMPLOYEE,
  purpose: 'Client visit',
  costCenterId: COST_CENTER,
  projectId: null,
  advanceId: null,
  totalNpr: '0.00',
  reimbursableNpr: '0.00',
  advanceAppliedNpr: '0.00',
  payableNpr: '0.00',
  overPolicy: false,
  status: 'draft',
  approvalRequestId: null,
  filedBy: USER,
  submittedAt: null,
  approvedAt: null,
  paidAt: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  employee,
  lines: [],
  advanceNumber: null,
  handoffStatus: null,
};
const usdClaim: ExpenseClaimDto = {
  ...draft,
  totalNpr: '1324.50',
  reimbursableNpr: '0.00',
  payableNpr: '0.00',
  overPolicy: true,
  version: 4,
  lines: [
    {
      id: LINE,
      claimId: CLAIM,
      lineNo: 1,
      expenseDate: '2026-12-07',
      categoryId: CATEGORY,
      merchant: null,
      description: null,
      paymentMethod: 'company_paid',
      currency: 'USD',
      amount: '10.00',
      taxAmount: '0.00',
      fxRate: '132.450000',
      fxRateDate: '2026-12-01',
      fxRateSource: 'manual',
      amountNpr: '1324.50',
      costCenterId: null,
      projectId: null,
      reimbursable: false,
      policyFlags: ['over_limit_escalate'],
      createdAt: AT,
      updatedAt: AT,
      categoryName: 'Travel',
      receiptDocumentIds: [DOCUMENT],
    },
  ],
};
const layout = {
  title: 'New expense',
  backHref: '/expenses',
  primaryLabel: 'Submit claim',
} as const;
const scanning = {
  documentId: DOCUMENT,
  versionId: VERSION,
  filename: 'r1.png',
  sizeBytes: 68,
  mimeType: 'image/png',
  status: 'quarantined',
  declaredMime: 'image/png',
};

const fetchMock = vi.fn<typeof fetch>();
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  resize.shrinkImage.mockImplementation((file: File) => Promise.resolve(file));
  fetchMock.mockReset();
  fetchMock.mockImplementation(() =>
    Promise.resolve(
      new Response(JSON.stringify(scanning), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function capture(container: HTMLElement) {
  const input = container.querySelector<HTMLInputElement>(
    'input[type="file"][capture="environment"]',
  );
  if (!input) throw new Error('No camera input');
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File(['x'.repeat(68)], 'r1.png', { type: 'image/png' })],
  });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}

async function type(area: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
  await act(() => {
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

describe('ClaimForm', () => {
  it('a new claim needs the purpose before a receipt; the first receipt creates the draft', async () => {
    actions.createClaimDraftAction.mockResolvedValue({ ok: true, claim: draft });
    mounted = await mountForm(
      <ClaimForm
        claim={null}
        categories={[category]}
        costCenters={[{ id: COST_CENTER, code: 'GENERAL', name: 'General' }]}
        projects={[]}
        today="2026-12-07"
        layout={layout}
      />,
    );
    const { container } = mounted;

    await capture(container);
    expect(container.textContent).toContain('Enter the purpose and the cost centre first.');
    expect(actions.createClaimDraftAction).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    const purpose = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!purpose) throw new Error('No purpose field');
    await type(purpose, 'Client visit');
    await capture(container);

    expect(actions.createClaimDraftAction).toHaveBeenCalledTimes(1);
    expect(actions.createClaimDraftAction).toHaveBeenCalledWith({
      purpose: 'Client visit',
      costCenterId: COST_CENTER,
      projectId: null,
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`/api/expenses/claims/${CLAIM}/receipts`);
    expect(init?.method).toBe('POST');
    expect(container.textContent).toContain('Checking file');
  });

  it('preserves saved line tax and accounting details on a draft save', async () => {
    const line = {
      ...usdClaim.lines[0]!,
      taxAmount: '1.25',
      description: 'Taxi to client',
      costCenterId: COST_CENTER,
      projectId: ACCOUNT,
    };
    const claim = { ...usdClaim, lines: [line] };
    actions.saveClaimAction.mockResolvedValue({ ok: true, claim });
    mounted = await mountForm(
      <ClaimForm
        claim={claim}
        categories={[category]}
        costCenters={[{ id: COST_CENTER, code: 'GENERAL', name: 'General' }]}
        projects={[]}
        today="2026-12-07"
        layout={layout}
      />,
    );
    const button = [...mounted.container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Save draft',
    );
    if (!button) throw new Error('No save button');
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    await settle();
    expect(actions.saveClaimAction).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            id: LINE,
            taxAmount: '1.25',
            description: 'Taxi to client',
            costCenterId: COST_CENTER,
            projectId: ACCOUNT,
          }),
        ],
      }),
    );
  });

  it('flags and totals show what the API answered', async () => {
    mounted = await mountForm(
      <ClaimForm
        claim={usdClaim}
        categories={[category]}
        costCenters={[{ id: COST_CENTER, code: 'GENERAL', name: 'General' }]}
        projects={[]}
        today="2026-12-07"
        layout={{ title: 'Expense claim EXP-0001', backHref: '/expenses', primaryLabel: 'Submit' }}
      />,
    );
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Over the limit: needs Management');
    expect(text).toContain('NPR 1,324.50 at the saved rate');
    expect(text).toContain('Total (NPR)');
    expect(text).toContain('Payable to you');
    // No native date box: the only date input is React Aria's hidden autofill input inside DatePicker (tabindex -1).
    const dateBoxes = [
      ...mounted.container.querySelectorAll<HTMLInputElement>('input[type="date"]'),
    ].filter((input) => input.tabIndex !== -1);
    expect(dateBoxes).toEqual([]);
  });
});
