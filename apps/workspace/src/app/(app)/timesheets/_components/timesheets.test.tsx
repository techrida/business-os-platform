// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDraft, localDraftKey, saveDraft } from '@/lib/local-draft';
import { choose, click, mountForm, submit, typeKeys } from '@/test/form-interactions';
import type { ApprovalRow, EntryRow } from '../types';

const actions = vi.hoisted(() => ({
  saveEntryAction: vi.fn(),
  workItemsAction: vi.fn(),
  projectOptionsAction: vi.fn(),
  deleteEntryAction: vi.fn(),
  submitEntriesAction: vi.fn(),
  decideEntriesAction: vi.fn(),
}));
vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
const { Logger } = await import('./logger');
const { EntriesTable, MyTime } = await import('./my-time');
const { Approvals } = await import('./approvals');
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.clearAllMocks();
  actions.workItemsAction.mockResolvedValue({ items: [] });
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

const entry: EntryRow = {
  id: 'one',
  userId: 'staff',
  projectId: 'project',
  workItemId: null,
  workDate: '2026-12-01',
  unit: 'hours',
  quantity: '2.5',
  hours: '2.50',
  billable: true,
  description: 'Draft work',
  status: 'draft',
  approvalRequestId: null,
  version: 1,
  updatedAt: '2026-12-01T00:00:00Z',
  projectCode: 'PRJ-01',
  workItemName: null,
  costCurrency: 'NPR',
  computedCost: '300.00',
  frozenCostRate: '120.00',
  computedBillableAmount: '500.00',
  frozenBillableRate: '200.00',
};
const controls = {
  canWrite: true,
  canSubmit: true,
  busy: false,
  selected: [],
  onSelect: vi.fn(),
  onEdit: vi.fn(),
  onDelete: vi.fn(),
};
const button = (name: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === name) ??
  null;
async function setDescription(value: string) {
  const textarea = mounted.container.querySelector<HTMLTextAreaElement>('textarea');
  if (!textarea) throw new Error('Description textarea was not rendered');

  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      value,
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

describe('Workday conversion', () => {
  it('previews half, full days and fractional hours using the configured workday', async () => {
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await choose(mounted.container, 'unit', 'Half day');
    expect(mounted.container.textContent).toContain('= 3.75 h (a full day is 7.50 h)');
    expect(
      Array.from(mounted.container.querySelectorAll('label')).some(
        (l) => l.textContent === 'Quantity',
      ),
    ).toBe(false);
    await choose(mounted.container, 'unit', 'Full day');
    expect(mounted.container.textContent).toContain('= 7.50 h');
    await choose(mounted.container, 'unit', 'Hours');
    const quantity = Array.from(mounted.container.querySelectorAll('label')).find(
      (l) => l.textContent === 'Quantity',
    )!;
    await typeKeys(document.getElementById(quantity.htmlFor), '2.5');
    expect(mounted.container.textContent).toContain('= 2.50 h');
  });
});
describe('Log time', () => {
  it('searches projects, allows no work item, and saves one half day as a draft', async () => {
    const projectId = '11111111-1111-4111-8111-111111111111';
    actions.projectOptionsAction.mockResolvedValue({
      items: [{ id: projectId, label: 'PRJ-01 — Alpha' }],
    });
    actions.saveEntryAction.mockResolvedValue({ ok: true });
    const onSaved = vi.fn();
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={onSaved}
        onCancel={vi.fn()}
      />,
    );
    const projectBox = mounted.container.querySelector('input[role="combobox"]');
    await typeKeys(projectBox, 'Alpha');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(actions.projectOptionsAction).toHaveBeenCalledWith('Alpha');
    await click(
      Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
        option.textContent?.includes('PRJ-01'),
      ) ?? null,
    );
    expect(actions.workItemsAction).toHaveBeenCalledWith(projectId);
    expect(mounted.container.querySelector('input[placeholder="None"]')).not.toBeNull();
    await choose(mounted.container, 'unit', 'Half day');
    const textarea = mounted.container.querySelector('textarea')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        'Design review',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    await submit(mounted.container);
    expect(actions.saveEntryAction).toHaveBeenCalledWith(
      {
        projectId,
        workItemId: null,
        workDate: '2026-12-01',
        unit: 'half_day',
        quantity: '1',
        billable: true,
        description: 'Design review',
      },
      expect.any(String),
      undefined,
    );
    expect(onSaved).toHaveBeenCalled();
  });
});
describe('Entry controls', () => {
  it('locks submitted rows while draft controls remain enabled', async () => {
    mounted = await mountForm(
      <EntriesTable
        {...controls}
        canCost={false}
        rows={[entry, { ...entry, id: 'two', description: 'Submitted work', status: 'submitted' }]}
      />,
    );
    const [draft, submitted] = Array.from(mounted.container.querySelectorAll('tbody tr'));
    expect(Array.from(draft!.querySelectorAll('button')).every((b) => !b.disabled)).toBe(true);
    expect(Array.from(submitted!.querySelectorAll('button')).every((b) => b.disabled)).toBe(true);
    expect(
      submitted!.querySelector(
        '[aria-label="Submitted entries are locked until they are returned"]',
      ),
    ).not.toBeNull();
  });
});

describe('Cost permission', () => {
  it('omits all cost and billable amount columns when not granted', async () => {
    mounted = await mountForm(<EntriesTable {...controls} canCost={false} rows={[entry]} />);
    expect(mounted.container.textContent).not.toMatch(
      /Cost|Billable amount|300\.00|500\.00|120\.00|200\.00/,
    );
  });
  it('shows frozen figures with the grant', async () => {
    mounted = await mountForm(<EntriesTable {...controls} canCost rows={[entry]} />);
    expect(mounted.container.textContent).toContain('Cost');
    expect(mounted.container.textContent).toContain('NPR 300.00');
    expect(mounted.container.textContent).toContain('NPR 500.00');
    expect(mounted.container.textContent).toContain('120.00/h');
  });
});

const row: ApprovalRow = {
  requestId: 'approval-1',
  version: 4,
  person: 'Asha',
  reason: 'Line manager',
  submittedAt: '2026-12-01T00:00:00Z',
  entry: {
    projectCode: 'PRJ-01',
    workItemId: null,
    workDate: '2026-12-01',
    unit: 'hours',
    quantity: '2.5',
    hours: '2.50',
    billable: true,
    description: 'Design',
  },
};
describe('Bulk approval', () => {
  it('requires a nonblank return reason, then sends the reason and request version', async () => {
    actions.decideEntriesAction.mockResolvedValue({
      result: { results: [{ approvalRequestId: row.requestId, outcome: 'done' }] },
    });
    mounted = await mountForm(<Approvals rows={[row]} total={1} canDecide />);
    await click(mounted.container.querySelector('[aria-label="Select all requests"]'));
    await click(button('Return'));
    expect(button('Confirm return')?.disabled).toBe(true);
    expect(actions.decideEntriesAction).not.toHaveBeenCalled();
    const textarea = document.querySelector('textarea')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        'Please add details',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    expect(button('Confirm return')?.disabled).toBe(false);
    await click(button('Confirm return'));
    expect(actions.decideEntriesAction).toHaveBeenCalledWith({
      decision: 'return',
      comment: 'Please add details',
      items: [{ approvalRequestId: 'approval-1', expectedVersion: 4 }],
    });
    expect(mounted.container.textContent).toContain('Done');
  });
  it('approves exactly the selected requests with their versions and shows each result', async () => {
    actions.decideEntriesAction.mockResolvedValue({
      result: {
        results: [
          { approvalRequestId: 'approval-1', outcome: 'done' },
          { approvalRequestId: 'approval-2', outcome: 'stale' },
        ],
      },
    });
    mounted = await mountForm(
      <Approvals
        rows={[row, { ...row, requestId: 'approval-2', version: 9, person: 'Bina' }]}
        total={2}
        canDecide
      />,
    );
    await click(mounted.container.querySelector('[aria-label="Select all requests"]'));
    await click(button('Approve'));
    expect(actions.decideEntriesAction).toHaveBeenCalledWith({
      decision: 'approve',
      items: [
        { approvalRequestId: 'approval-1', expectedVersion: 4 },
        { approvalRequestId: 'approval-2', expectedVersion: 9 },
      ],
    });
    const rows = mounted.container.querySelectorAll('tbody tr');
    expect(rows[0]?.textContent).toContain('Done');
    expect(rows[1]?.textContent).toContain('Changed since you opened it, reload');
  });
});
describe('Pending count', () => {
  it('drops each completed decision from the pending count', async () => {
    actions.decideEntriesAction.mockResolvedValue({
      result: {
        results: [
          { approvalRequestId: 'approval-1', outcome: 'done' },
          { approvalRequestId: 'approval-2', outcome: 'stale' },
        ],
      },
    });
    mounted = await mountForm(
      <Approvals
        rows={[row, { ...row, requestId: 'approval-2', version: 9, person: 'Bina' }]}
        total={2}
        canDecide
      />,
    );
    expect(mounted.container.textContent).toContain('2 pending time entries');
    await click(mounted.container.querySelector('[aria-label="Select all requests"]'));
    await click(button('Approve'));
    expect(mounted.container.textContent).toContain('1 pending time entry');
  });
});

describe('Returned entries', () => {
  it('shows the approver reason alongside the returned status', async () => {
    mounted = await mountForm(
      <EntriesTable
        {...controls}
        canCost={false}
        rows={[{ ...entry, status: 'returned', reason: 'Please include meeting notes' }]}
      />,
    );
    expect(mounted.container.textContent).toContain('Returned');
    expect(mounted.container.textContent).toContain('Please include meeting notes');
  });
});

describe('Logger draft preservation', () => {
  it.each(['delete', 'submit'])('preserves unsaved form values after row %s', async (kind) => {
    actions.deleteEntryAction.mockResolvedValue({ ok: true });
    actions.submitEntriesAction.mockResolvedValue({ ok: true });
    mounted = await mountForm(
      <MyTime
        today="2026-12-01"
        settings={{ ok: true, data: { workdayHours: '7.5', version: 1 } }}
        entries={{ ok: true, data: { rows: [entry], total: 1 } }}
        projects={[]}
        canWrite
        canSubmit
        canCost={false}
        from="2026-12-01"
        to="2026-12-01"
        status=""
        offset={0}
      />,
    );
    const quantity = [...mounted.container.querySelectorAll('label')].find(
      (l) => l.textContent === 'Quantity',
    )!;
    await typeKeys(document.getElementById(quantity.htmlFor), '3.25');
    const textarea = mounted.container.querySelector('textarea')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        'Unsaved work',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    if (kind === 'delete') {
      await click(button('Delete'));
      await click(button('Delete entry'));
      expect(actions.deleteEntryAction).toHaveBeenCalled();
    } else {
      await click(mounted.container.querySelector('[aria-label="Select entry Draft work"]'));
      await click(button('Submit for approval'));
      expect(actions.submitEntriesAction).toHaveBeenCalled();
    }
    expect(mounted.container.querySelector('textarea')?.value).toBe('Unsaved work');
    const currentQuantity = [...mounted.container.querySelectorAll('label')].find(
      (l) => l.textContent === 'Quantity',
    )!;
    expect((document.getElementById(currentQuantity.htmlFor) as HTMLInputElement).value).toBe(
      '3.25',
    );
  });
});
describe('unsent description on this device', () => {
  beforeEach(() => window.localStorage.clear());

  it("typing a new entry's description keeps it", async () => {
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        draftOwner="staff"
      />,
    );
    await setDescription('Design review');

    expect(
      loadDraft(localDraftKey('timesheet.description', 'staff', 'new')),
    ).toBe('Design review');
  });

  it('kept description comes back', async () => {
    saveDraft(localDraftKey('timesheet.description', 'staff', 'new'), 'Kept work');

    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        draftOwner="staff"
      />,
    );
    await act(() => Promise.resolve());

    expect(mounted.container.querySelector('textarea')?.value).toBe('Kept work');
  });

  it('a saved entry removes the kept description; an error keeps it', async () => {
    const key = localDraftKey('timesheet.description', 'staff', 'new');
    const projectId = '11111111-1111-4111-8111-111111111111';
    actions.projectOptionsAction.mockResolvedValue({
      items: [{ id: projectId, label: 'PRJ-01 — Alpha' }],
    });
    actions.saveEntryAction.mockResolvedValue({ ok: true });
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        draftOwner="staff"
      />,
    );
    await typeKeys(mounted.container.querySelector('input[role="combobox"]'), 'Alpha');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await click(
      Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
        option.textContent?.includes('PRJ-01'),
      ) ?? null,
    );
    await choose(mounted.container, 'unit', 'Half day');
    saveDraft(key, 'Earlier text');
    await setDescription('Design review');
    expect(loadDraft(key)).toBe('Design review');
    await submit(mounted.container);
    await act(() => Promise.resolve());

    expect(loadDraft(key)).toBeNull();
    await mounted.unmount();
    window.localStorage.clear();

    actions.saveEntryAction.mockResolvedValue({ error: 'Could not save' });
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        draftOwner="staff"
      />,
    );
    await typeKeys(mounted.container.querySelector('input[role="combobox"]'), 'Alpha');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    await click(
      Array.from(document.querySelectorAll('[role="option"]')).find((option) =>
        option.textContent?.includes('PRJ-01'),
      ) ?? null,
    );
    await choose(mounted.container, 'unit', 'Half day');
    await setDescription('Design review');
    await submit(mounted.container);
    await act(() => Promise.resolve());

    expect(loadDraft(key)).toBe('Design review');
  });

  it('editing an existing entry keeps nothing', async () => {
    const key = localDraftKey('timesheet.description', 'staff', 'new');
    saveDraft(key, 'Kept work');
    mounted = await mountForm(
      <Logger
        today="2026-12-01"
        workdayHours="7.5"
        projects={[]}
        edit={entry}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        draftOwner="staff"
      />,
    );
    await setDescription('Edited work');

    expect(mounted.container.querySelector('textarea')?.value).toBe('Edited work');
    expect(loadDraft(key)).toBe('Kept work');
  });
});
