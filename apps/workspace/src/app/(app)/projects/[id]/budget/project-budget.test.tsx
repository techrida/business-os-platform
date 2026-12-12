// @vitest-environment jsdom
import { CreateProjectBudgetBodySchema, type ProjectBudgetDto } from '@bos/contracts';
import { mountForm, click, fill, typeKeys, submit } from '@/test/form-interactions';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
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
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '33333333-3333-4333-8333-333333333333',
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
  approvalRequestId: '44444444-4444-4444-8444-444444444444',
  reason: null,
  version: 3,
};
const draft: ProjectBudgetDto = {
  ...baseline,
  id: '22222222-2222-4222-8222-222222222222',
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
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency={baseline.currency}
        budgets={[baseline, draft]}
        canWrite
        canSubmit
      />,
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
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...baseline, status: 'draft', version: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency={baseline.currency}
        budgets={[]}
        canWrite
        canSubmit
      />,
    );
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
    const raw = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof raw !== 'string') throw new Error('Expected a JSON request body.');
    const payload: unknown = JSON.parse(raw);
    const body = CreateProjectBudgetBodySchema.parse(payload);
    expect(body.budget.total).toBe('0.30');
    expect(body.budget.totalNpr).toBe('0.30');
    expect(body.budget.lines.map((line) => line.nprEquivalent)).toEqual(['0.1', '0.2']);
  });

  it('switches a saved baseline between summary and editor, saving or discarding changes', async () => {
    const saved = {
      ...baseline,
      status: 'draft' as const,
      approvedAt: null,
      approvalRequestId: null,
    };
    const updated = {
      ...saved,
      version: saved.version + 1,
      lines: [{ ...saved.lines[0]!, description: 'Updated delivery' }],
    };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(updated));
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency="NPR"
        budgets={[saved]}
        canWrite
        canSubmit
      />,
    );
    const button = (label: string) =>
      [...view.container.querySelectorAll('button')].find((item) => item.textContent === label) ??
      null;
    expect(view.container.querySelector('form')).toBeNull();
    expect(view.container.textContent).toContain('Delivery');
    await click(button('Edit'));
    expect(view.container.textContent).not.toContain('Original project budget');
    await fill(view.container.querySelector('fieldset input:not([inputmode])'), 'Updated delivery');
    await click(button('Save draft'));
    expect(view.container.querySelector('form')).toBeNull();
    expect(view.container.textContent).toContain('Updated delivery');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PUT');

    await click(button('Edit'));
    await fill(view.container.querySelector('fieldset input:not([inputmode])'), 'Discard this');
    await click(button('Cancel'));
    expect(view.container.querySelector('form')).toBeNull();
    expect(view.container.textContent).toContain('Updated delivery');
    expect(view.container.textContent).not.toContain('Discard this');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a rejected revision editable after a failed save and reopens it on success', async () => {
    const rejected = { ...draft, status: 'rejected' as const };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: { message: 'Version conflict' } }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json({ ...draft, version: 2 }));
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency="NPR"
        budgets={[baseline, rejected]}
        canWrite
        canSubmit
      />,
    );
    const button = (label: string) =>
      [...view.container.querySelectorAll('button')].find((item) => item.textContent === label) ??
      null;
    expect(view.container.querySelector('form')).toBeNull();
    expect(button('Submit for approval')).toBeNull();
    await click(button('Edit'));
    await click(button('Save draft'));
    expect(view.container.querySelector('form')).not.toBeNull();
    await click(button('Save draft'));
    expect(view.container.querySelector('form')).toBeNull();
    expect(button('Submit for approval')).not.toBeNull();
    expect(view.container.textContent).toContain('Immutable baseline');
  });

  it('blocks submission while the saved draft has unsaved edits', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency={baseline.currency}
        budgets={[baseline, draft]}
        canWrite
        canSubmit
      />,
    );
    const approval = () =>
      [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Submit for approval',
      )!;
    expect(approval().disabled).toBe(false);
    await click(
      [...view.container.querySelectorAll('button')].find(
        (button) => button.textContent === 'Edit',
      ) ?? null,
    );
    await fill(view.container.querySelector('fieldset input:not([inputmode])'), 'Changed delivery');
    expect(approval().disabled).toBe(true);
    expect(approval().parentElement?.tabIndex).toBe(0);
    await click(approval());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    await fill(view.container.querySelector('fieldset input:not([inputmode])'), 'Delivery');
    expect(approval().disabled).toBe(false);
  });

  it('confirms submission with the approval band, version and fresh idempotency key', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...draft, status: 'pending_approval', version: 2 }));
    vi.stubGlobal('fetch', fetchMock);
    view = await mountForm(
      <ProjectBudget
        projectId={baseline.projectId}
        projectCurrency={baseline.currency}
        budgets={[baseline, draft]}
        canWrite={false}
        canSubmit
      />,
    );
    expect(view.container.querySelector('form')).toBeNull();
    expect(
      [...view.container.querySelectorAll('button')].some(
        (button) => button.textContent === 'Edit',
      ),
    ).toBe(false);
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
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/projects/${baseline.projectId}/budgets/${draft.id}/submit`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        },
        body: JSON.stringify({ expectedVersion: 1 }),
      },
    );
    expect(view.container.textContent).not.toContain('Submit for approval');
  });

  function mountRefreshable(canWrite: boolean) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    view = {
      container,
      async unmount() {
        await act(() => Promise.resolve(root.unmount()));
        container.remove();
      },
    };
    const render = (budgets: ProjectBudgetDto[]) =>
      act(() =>
        Promise.resolve(
          root.render(
            <ProjectBudget
              projectId={baseline.projectId}
              projectCurrency={baseline.currency}
              budgets={budgets}
              canWrite={canWrite}
              canSubmit
            />,
          ),
        ),
      );
    const button = (scope: ParentNode, label: string) =>
      [...scope.querySelectorAll('button')].find((item) => item.textContent === label) ?? null;
    const dialog = () => document.querySelector('[role="dialog"]');
    return { container, render, button, dialog };
  }

  // Both the PM and read-only reviewers can submit the saved summary.
  describe.each([
    ['without write access', false],
    ['as the PM who edits the draft', true],
  ])('refreshing %s', (_, canWrite) => {
    it('marks each server refresh and keeps the submit dialog open through one of the same draft version', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ ...draft, status: 'pending_approval', version: 2 }));
      vi.stubGlobal('fetch', fetchMock);
      const { container, render, button, dialog } = mountRefreshable(canWrite);
      await render([baseline, draft]);
      const refreshes = () =>
        container.querySelector('[data-server-refreshes]')?.getAttribute('data-server-refreshes');
      expect(refreshes()).toBe('0');
      await click(button(container, 'Submit for approval'));

      await render([{ ...baseline }, { ...draft }]);

      expect(refreshes()).toBe('1');
      expect(dialog()).not.toBeNull();
      await click(button(dialog()!, 'Submit for approval'));
      expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ expectedVersion: 1 }));
    });

    it('closes the submit dialog when a refresh brings a new draft version, so it is reviewed again', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ ...draft, status: 'pending_approval', version: 3 }));
      vi.stubGlobal('fetch', fetchMock);
      const { container, render, button, dialog } = mountRefreshable(canWrite);
      await render([baseline, draft]);
      await click(button(container, 'Submit for approval'));

      await render([baseline, { ...draft, totalNpr: '2000000.00', version: 2 }]);

      expect(dialog()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(container.textContent).toContain('20,00,000.00');
      expect(container.textContent).toContain('This budget changed while you were reviewing it.');

      await click(button(container, 'Submit for approval'));
      await click(button(dialog()!, 'Submit for approval'));
      expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ expectedVersion: 2 }));
    });

    it('ignores an older refresh that lands after the budget was submitted', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(Response.json({ ...draft, status: 'pending_approval', version: 2 })),
      );
      const { container, render, button, dialog } = mountRefreshable(canWrite);
      await render([baseline, draft]);
      await click(button(container, 'Submit for approval'));
      await click(button(dialog()!, 'Submit for approval'));
      expect(button(container, 'Submit for approval')).toBeNull();

      await render([{ ...baseline }, { ...draft }]);

      expect(button(container, 'Submit for approval')).toBeNull();
      expect(container.textContent).toContain('Pending approval');
    });
  });
});
