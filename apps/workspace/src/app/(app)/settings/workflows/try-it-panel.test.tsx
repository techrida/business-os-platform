// @vitest-environment jsdom
import type { ApprovalFact } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm, settle, typeKeys } from '@/test/form-interactions';

import type { TryItRequest, TryItResult } from './try-it';
import { TryItPanel } from './try-it-panel';

const actions = vi.hoisted(() => ({
  tryWorkflowAction: vi.fn<(input: TryItRequest) => Promise<TryItResult>>(),
}));
vi.mock('./actions', () => ({ tryWorkflowAction: actions.tryWorkflowAction }));

const MEMO_FACTS: ApprovalFact[] = [
  { key: 'amountNpr', label: 'Total amount (NPR)', kind: 'money' },
];

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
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
  mounted = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function mountPanel(people: Record<string, string> = {}) {
  mounted = await mountForm(
    <TryItPanel
      workflowKey="test_memo"
      documentType="test_memo"
      version={3}
      publishedVersion={2}
      facts={MEMO_FACTS}
      people={people}
      groupNames={{}}
    />,
  );
  const { container } = mounted;
  const box = (label: string) => {
    const labelEl = [...container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === label,
    );
    return labelEl ? container.querySelector(`#${CSS.escape(labelEl.htmlFor)}`) : null;
  };
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
  return { container, box, button };
}

it('asks for every value before trying', async () => {
  const { container, button } = await mountPanel();
  await click(button('Try it'));
  expect(container.textContent).toContain('Enter a value.');
  expect(actions.tryWorkflowAction).not.toHaveBeenCalled();
});

it('tries the version and the version in use with the typed values', async () => {
  const step = {
    seq: 1,
    kind: 'role' as const,
    roleKey: 'finance' as const,
    reason: 'Finance signs',
    eligibleUserIds: ['u1'],
    blocked: false,
  };
  const plan = (steps: (typeof step)[]) => ({ steps, blocked: false, warnings: [] });
  actions.tryWorkflowAction.mockResolvedValue({
    ok: true,
    runs: [
      { version: 3, inUse: false, plan: plan([step]) },
      {
        version: 2,
        inUse: true,
        plan: {
          ...plan([]),
          warnings: [
            {
              code: 'step_without_approver',
              stepId: 'fin',
              message: 'No one can approve step "fin" right now.',
            },
          ],
        },
      },
    ],
  });
  const { container, box, button } = await mountPanel({ u1: 'Mina' });
  await typeKeys(box('Total amount (NPR)'), '5000');
  await click(button('Try it'));
  await settle();
  expect(actions.tryWorkflowAction).toHaveBeenCalledWith({
    documentType: 'test_memo',
    version: 3,
    publishedVersion: 2,
    facts: { amountNpr: '5000' },
  });
  const text = container.textContent ?? '';
  expect(text).toContain('Version 3 (draft)');
  expect(text).toContain('Version 2 (in use)');
  expect(text).toContain('Step 1: Role: Finance');
  expect(text).toContain('Can approve: Mina');
  expect(text).toContain('No approval is needed for these values.');
  expect(text).toContain('Check before publishing:');
  expect(text).toContain('No one can approve step "fin" right now.');
});

it('shows the refusal the API gave', async () => {
  actions.tryWorkflowAction.mockResolvedValue({
    ok: false,
    message: 'fact "isEmergency" is missing',
  });
  const { container, box, button } = await mountPanel();
  await typeKeys(box('Total amount (NPR)'), '1');
  await click(button('Try it'));
  await settle();
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('fact "isEmergency" is missing');
});
