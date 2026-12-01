// @vitest-environment jsdom
import { CreateProjectBudgetBodySchema, type ProjectBudgetDto } from '@bos/contracts';
import { mountForm, click, fill, typeKeys, submit } from '@/test/form-interactions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ProjectBudget } from './project-budget';

let view: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await view?.unmount();
  vi.unstubAllGlobals();
});

const baseline: ProjectBudgetDto = {
  id: 'budget-1',
  projectId: 'project-1',
  kind: 'baseline',
  revisionNo: 0,
  status: 'approved',
  currency: 'NPR',
  total: '1000000.00',
  totalNpr: '1000000.00',
  varianceNpr: null,
  lines: [
    {
      category: 'labour',
      description: 'Delivery',
      amount: '1000000.00',
      nprEquivalent: '1000000.00',
    },
  ],
  approvedAt: '2026-11-01T00:00:00Z',
  approvalRequestId: 'approval-1',
  reason: null,
  version: 3,
};
const draft: ProjectBudgetDto = {
  ...baseline,
  id: 'budget-2',
  kind: 'revision',
  revisionNo: 1,
  status: 'draft',
  total: '1000000.01',
  totalNpr: '1000000.01',
  varianceNpr: '0.01',
  lines: [
    {
      category: 'labour',
      description: 'Delivery',
      amount: '1000000.01',
      nprEquivalent: '1000000.01',
    },
  ],
  approvedAt: null,
  approvalRequestId: null,
  reason: 'Added cost',
  version: 1,
};

describe('Project budget', () => {
  it('shows the immutable baseline and revision history with signed variance', async () => {
    view = await mountForm(
      <ProjectBudget projectId="project-1" budgets={[baseline, draft]} canWrite canSubmit />,
    );
    const card = [...view.container.querySelectorAll('section')].find((section) =>
      section.textContent?.includes('Baseline budget · v1.0'),
    );
    expect(card?.textContent).toContain('Immutable baseline');
    expect(card?.textContent).toContain('Management');
    const history = [...view.container.querySelectorAll('table')].find(
      (table) => table.caption?.textContent === 'Revision history and variance',
    )!;
    expect(history.rows[1]?.textContent).toContain('Revision #1');
    expect(history.textContent).toContain('+NPR 0.01');
    expect(history.textContent).toContain('Added cost');
    await click(history.querySelector('button[aria-label="View Revision #1 lines"]'));
    expect(
      [...view.container.querySelectorAll('caption')].some(
        (caption) => caption.textContent === 'Revision #1 line items',
      ),
    ).toBe(true);
  });

  it('creates a baseline with exact summed hundredths and synced NPR amounts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ ...baseline, status: 'draft', version: 1 }),
      });
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(<ProjectBudget projectId="project-1" budgets={[]} canWrite canSubmit />);
    await click(
      [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Add line',
      ) ?? null,
    );
    const lines = view.container.querySelectorAll('fieldset');
    for (const [index, amount] of ['0.1', '0.2'].entries()) {
      const line = lines[index]!;
      await fill(line.querySelector('input:not([inputmode])'), 'Delivery');
      await typeKeys(line.querySelector('input[inputmode="decimal"]:not([readonly])'), amount);
    }
    await submit(view.container);
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1].body);
    expect(CreateProjectBudgetBodySchema.safeParse(body).success).toBe(true);
    expect(body.budget.total).toBe('0.30');
    expect(body.budget.totalNpr).toBe('0.30');
    expect(body.budget.lines.map((line: { nprEquivalent: string }) => line.nprEquivalent)).toEqual([
      '0.1',
      '0.2',
    ]);
  });

  it('confirms submission with the approval band, version and fresh idempotency key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ...draft, status: 'pending_approval', version: 2 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId="project-1"
        budgets={[baseline, draft]}
        canWrite={false}
        canSubmit
      />,
    );
    await click(
      [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Submit for approval',
      ) ?? null,
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Management + Founder');
    await click(
      [...dialog.querySelectorAll('button')].find(
        (button) => button.textContent === 'Submit for approval',
      ) ?? null,
    );
    expect(fetchMock).toHaveBeenCalledWith('/api/projects/project-1/budgets/budget-2/submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
      body: JSON.stringify({ expectedVersion: 1 }),
    });
    expect(view.container.textContent).not.toContain('Submit for approval');
  });
});
