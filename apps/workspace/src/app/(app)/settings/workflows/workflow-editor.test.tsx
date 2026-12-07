// @vitest-environment jsdom
import { act, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { click, mountForm, paste, submit, typeKeys } from '@/test/form-interactions';

import { IDLE } from '../action-state';

import { workflowTypeLabel } from './labels';
import { WorkflowEditor } from './workflow-editor';

const id = '11111111-1111-4111-8111-111111111111';
const spec = {
  documentType: 'test_memo',
  steps: [{ id: 'review', kind: 'user', user: id, reason: 'Review' }],
  rules: [],
};
function render(
  users: { id: string; label: string; name: string; email: null; role?: string }[] | null,
) {
  return renderToStaticMarkup(
    <WorkflowEditor
      action={() => Promise.resolve(IDLE)}
      mode="version"
      documentType="test_memo"
      initialSpec={spec}
      submitLabel="Save"
      groupKeys={[]}
      users={users}
    />,
  );
}
it('shows names in person selectors while retaining the internal target', () => {
  const html = render([{ id, label: 'Mina', name: 'Mina', email: null, role: 'Sales' }]);
  // The person reads by name and role in the one member picker, never by the id the form keeps.
  expect(html).toMatch(/role="combobox"[^>]*value="Mina Sales"/);
  expect(html).not.toContain(`value="${id}" list=`);
  expect(html).not.toContain('User id');
});
it('retains a missing directory target instead of silently substituting a person', () => {
  const html = render(null);
  expect(html).toMatch(/role="combobox"[^>]*value="Current person \(name unavailable\)"/);
  expect(html).toContain('&quot;user&quot;:&quot;' + id);
});

function renderSpec(initialSpec: unknown, mode: 'create' | 'version' = 'version') {
  return renderToStaticMarkup(
    <WorkflowEditor
      action={() => Promise.resolve(IDLE)}
      mode={mode}
      documentType="test_memo"
      initialSpec={initialSpec}
      submitLabel="Save"
      groupKeys={[]}
      users={null}
    />,
  );
}
it('hides the JSON toggle for a new workflow and for a saved spec the form can show (U23-Q4)', () => {
  for (const html of [renderSpec(undefined, 'create'), renderSpec(spec)]) {
    expect(html).not.toContain('JSON (advanced)');
    expect(html).not.toContain('JSON editor');
  }
});
it('offers the JSON toggle for a saved spec the form cannot show (U23-Q4)', () => {
  const unshowable = {
    ...spec,
    steps: [
      {
        id: 'head',
        kind: 'department_head',
        fallbackRole: 'operations_head',
        role: 'finance',
        reason: 'x',
      },
    ],
  };
  const html = renderSpec(unshowable);
  expect(html).toContain('JSON (advanced)');
  expect(html).toContain('The form cannot show this spec');
});
// migration 0110's tax_invoice route (F1-Q30): rules only, on the submit facts `fromSchedule` and `kind`.
const taxInvoiceRoute = {
  documentType: 'tax_invoice',
  steps: [],
  rules: [
    {
      id: 'manual-invoice',
      when: { field: 'fromSchedule', op: 'eq', value: false },
      add: { id: 'accountant', kind: 'role', role: 'accountant', reason: 'Accountant checks' },
      position: 'end',
      reason: 'Accountant check: a manual invoice',
    },
    {
      id: 'finance-approves',
      when: { field: 'kind', op: 'eq', value: 'tax_invoice' },
      add: { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance approves' },
      position: 'end',
      reason: 'Finance approves every tax invoice',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
it('opens the tax invoice route in the form without the JSON toggle (U23-Q4)', () => {
  const html = renderSpec(taxInvoiceRoute);
  expect(html).not.toContain('JSON (advanced)');
  expect(html).not.toContain('The form cannot show this spec');
  expect(html).toContain(
    '<option value="fromSchedule" selected="">From an approved billing schedule</option>',
  );
  expect(html).toContain('<option value="false" selected="">No</option>');
  expect(html).toContain('<option value="tax_invoice" selected="">Tax invoice</option>');
  // No amount field or amount wording on a fact rule.
  expect(html).not.toContain('>Amount<');
  expect(html).not.toContain('When amountNpr');
  // The saved spec goes out unchanged, false as a boolean.
  expect(html).toContain('&quot;value&quot;:false');
});

// The editor posts only the hidden `spec` JSON, built from its state; the number boxes post nothing.
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const amountRoute = {
  ...spec,
  rules: [
    {
      id: 'big',
      when: { field: 'amountNpr', op: 'gt', value: '100' },
      add: { id: 'founder', kind: 'role', role: 'founder', reason: 'Founder approves' },
      position: 'end',
      reason: 'Large amounts',
    },
  ],
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

async function mountEditor(initialSpec: unknown) {
  mounted = await mountForm(
    <WorkflowEditor
      action={() => Promise.resolve(IDLE)}
      mode="version"
      documentType="test_memo"
      initialSpec={initialSpec}
      submitLabel="Save"
      groupKeys={[]}
      users={null}
    />,
  );
  const { container } = mounted;
  const box = (label: string) => {
    const labelEl = [...container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === label,
    );
    const input = labelEl ? container.querySelector(`#${CSS.escape(labelEl.htmlFor)}`) : null;
    if (!(input instanceof HTMLInputElement)) throw new Error(`Missing box ${label}`);
    return input;
  };
  const posted = () => {
    const text = new FormData(container.querySelector('form')!).get('spec');
    expect(typeof text === 'string' && text !== '').toBe(true);
    return JSON.parse(text as string) as {
      rules: { when: { value: unknown } }[];
      sla: { remindAfterHours: number; escalateAfterHours: number };
    };
  };
  return { container, box, posted };
}

async function selectAll(input: HTMLInputElement) {
  await act(() => {
    input.focus();
    input.setSelectionRange(0, input.value.length);
    return Promise.resolve();
  });
}

it('saves the stored amount unchanged until the admin edits it', async () => {
  const { box, posted } = await mountEditor(amountRoute);
  expect(box('Amount').value).toBe('100.00');
  expect(posted().rules[0]!.when.value).toBe('100');
  expect(posted().sla).toMatchObject({ remindAfterHours: 24, escalateAfterHours: 72 });
});

it('refuses a minus in the amount, so the saved amount is never negative', async () => {
  const { container, box, posted } = await mountEditor(amountRoute);
  const amount = box('Amount');
  await selectAll(amount);
  await typeKeys(amount, '7');
  expect(amount.value).toBe('7');
  await typeKeys(amount, '-');
  expect(amount.value).toBe('7');
  expect(posted().rules[0]!.when.value).toBe('7');

  await selectAll(amount);
  await typeKeys(amount, '-5');
  expect(amount.value).toBe('5');
  expect(posted().rules[0]!.when.value).toBe('5');

  await selectAll(amount);
  await paste(amount, '-5');
  expect(amount.value).toBe('5');
  expect(posted().rules[0]!.when.value).toBe('5');
  expect(container.querySelector('input[name="spec"]')!.getAttribute('value')).not.toContain('-5');
});

it('groups the amount in lakh style and saves the plain number', async () => {
  const { box, posted } = await mountEditor(amountRoute);
  const amount = box('Amount');
  await selectAll(amount);
  await typeKeys(amount, '1250000');
  expect(amount.value).toBe('12,50,000');
  expect(posted().rules[0]!.when.value).toBe('1250000');
  // Leaving the box (as clicking Save does) pads the display to two decimals; the saved amount stays `1250000`.
  await act(() => Promise.resolve(amount.blur()));
  expect(amount.value).toBe('12,50,000.00');
  expect(posted().rules[0]!.when.value).toBe('1250000');
});

it('takes whole hours only in the reminder and escalation boxes', async () => {
  const { box, posted } = await mountEditor(amountRoute);
  const remind = box('Remind after (hours)');
  const escalate = box('Escalate after (hours)');
  expect(remind.inputMode).toBe('numeric');
  expect(escalate.inputMode).toBe('numeric');

  await selectAll(remind);
  await typeKeys(remind, '-1.5');
  expect(remind.value).toBe('15');
  await selectAll(escalate);
  await typeKeys(escalate, '4-8.');
  expect(escalate.value).toBe('48');
  expect(posted().sla).toMatchObject({ remindAfterHours: 15, escalateAfterHours: 48 });
});

const withThreshold = (value: string) => ({
  ...amountRoute,
  rules: [{ ...amountRoute.rules[0]!, when: { field: 'amountNpr', op: 'gt', value } }],
});

it('names the amount once: the label says Amount and the box shows NPR', () => {
  const html = renderSpec(amountRoute);
  expect(html).toContain('>Amount<');
  expect(html).not.toContain('Amount (NPR)');
  expect(html).toMatch(/<span[^>]*>NPR<\/span>/);
});

it('opens a stored 100000.000 threshold as 100000 and saves it without the padding', async () => {
  const { container, box, posted } = await mountEditor(withThreshold('100000.000'));
  expect(box('Amount').value).toBe('1,00,000.00');
  expect(posted().rules[0]!.when.value).toBe('100000');
  await submit(container);
  expect(container.textContent).not.toContain('Enter an amount');
});

it('says a stored negative threshold must be zero or more when Save is pressed', async () => {
  const { container } = await mountEditor(withThreshold('-5'));
  await submit(container);
  expect(container.textContent).toContain('Enter an amount of zero or more.');
  expect(container.textContent).not.toContain('up to two decimal places');
});

it('marks a rule the builder cannot show as advanced and saves it unchanged', () => {
  const html = renderSpec({
    ...spec,
    rules: [
      {
        id: 'multi',
        when: {
          all: [
            { field: 'amountNpr', op: 'gt', value: '1' },
            { field: 'x', op: 'eq', value: 'y' },
          ],
        },
        add: { id: 'extra', kind: 'role', role: 'finance', reason: 'Extra' },
        reason: 'Two fields',
      },
    ],
  });
  expect(html).toContain('Condition (advanced)');
  expect(html).toContain('the fact &quot;x&quot; is not in the fact list of this document type');
  expect(html).not.toContain('JSON (advanced)');
  expect(html).toContain('&quot;field&quot;:&quot;x&quot;');
});

it('opens the timesheet route with its person step and fallback roles in the form', () => {
  const html = renderSpec({
    documentType: 'timesheet_entry',
    steps: [
      {
        id: 'line_manager',
        kind: 'department_head',
        fallbackRoles: ['operations_head', 'management'],
        reason: 'Line manager',
      },
      {
        id: 'project_manager',
        kind: 'fact_user',
        fact: 'projectManagerUserId',
        fallbackRoles: ['operations_head', 'management'],
        reason: 'Project Manager',
      },
    ],
    rules: [],
  });
  expect(html).not.toContain('JSON (advanced)');
  expect(html).toContain(
    '<option value="fact_user" selected="">A person named on the request</option>',
  );
  expect(html).toContain(
    '<option value="projectManagerUserId" selected="">Project manager</option>',
  );
  expect(html).toContain('Fallback role 2');
});

it('adds a condition to a rule and posts an all group', async () => {
  const { container, posted } = await mountEditor(amountRoute);
  await click(
    [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.startsWith('Add condition'),
    ) ?? null,
  );
  const label = [...container.querySelectorAll('label')].filter(
    (l) => l.textContent?.trim() === 'Amount',
  )[1];
  const input = label ? container.querySelector(`#${CSS.escape(label.htmlFor)}`) : null;
  if (!(input instanceof HTMLInputElement)) throw new Error('Missing the second Amount box');
  await selectAll(input);
  await typeKeys(input, '5000');
  expect(posted().rules[0]!.when).toEqual({
    all: [
      { field: 'amountNpr', op: 'gt', value: '100' },
      { field: 'amountNpr', op: 'gt', value: '5000' },
    ],
  });
});

it('offers no rule for a document type that sends no facts', () => {
  const html = renderSpec({
    documentType: 'emergency_review',
    steps: [{ id: 'm', kind: 'role', role: 'management', reason: 'Review' }],
    rules: [],
  });
  expect(html).toContain('This document type sends no facts, so a rule cannot test anything yet.');
  expect(html).toMatch(/disabled=""[^>]*>Add rule</);
});

it('shows name, key and document type problems on their fields, not in the list', async () => {
  mounted = await mountForm(
    <WorkflowEditor
      action={() => Promise.resolve(IDLE)}
      mode="create"
      documentType=""
      initialSpec={undefined}
      submitLabel="Create as draft"
      groupKeys={[]}
      users={null}
    />,
  );
  const { container } = mounted;
  await submit(container);
  const text = container.textContent ?? '';
  const count = (needle: string) => text.split(needle).length - 1;
  expect(count('Enter a name.')).toBe(1);
  expect(count('Choose a document type.')).toBe(1);
  expect(count('Use lowercase letters, digits, _ . - (start with a letter, max 64).')).toBe(1);
  const box = (label: string) => {
    const labelEl = [...container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === label,
    );
    return labelEl ? container.querySelector(`#${CSS.escape(labelEl.htmlFor)}`) : null;
  };
  expect(box('Workflow name')?.getAttribute('aria-invalid')).toBe('true');
  expect(box('Key')?.getAttribute('aria-invalid')).toBe('true');
  const list = [...container.querySelectorAll('[role="alert"]')].find((a) =>
    a.textContent?.includes('Fix these before saving:'),
  );
  const items = [...(list?.querySelectorAll('li') ?? [])].map((li) => li.textContent ?? '');
  expect(items.filter((i) => i.startsWith('documentType'))).toEqual([]);
});

it('asks before a document type change removes the rules; cancel keeps them, no rules changes at once', async () => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  mounted = await mountForm(
    <WorkflowEditor
      action={() => Promise.resolve(IDLE)}
      mode="create"
      documentType=""
      initialSpec={undefined}
      submitLabel="Create as draft"
      groupKeys={[]}
      users={null}
    />,
  );
  const { container } = mounted;
  const typeTrigger = () => {
    const labelEl = [...container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === 'Document type',
    );
    const trigger = labelEl?.parentElement?.parentElement?.querySelector('button');
    if (!trigger) throw new Error('Missing document type select');
    return trigger;
  };
  const chooseType = async (type: string) => {
    await click(typeTrigger());
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent?.trim() === workflowTypeLabel(type),
    );
    if (!option) throw new Error(`Missing option ${type}`);
    await click(option);
  };
  const button = (root: ParentNode, name: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
  const ruleCount = () =>
    [...container.querySelectorAll('label')].filter((l) => l.textContent?.trim() === 'Rule id')
      .length;
  const dialog = () => document.querySelector('[role="dialog"]');

  // No rules yet: the type changes at once.
  await chooseType('test_memo');
  expect(dialog()).toBeNull();
  expect(typeTrigger().textContent).toContain(workflowTypeLabel('test_memo'));

  await click(button(container, 'Add rule'));
  expect(ruleCount()).toBe(1);

  // Cancel keeps the old type and the rule.
  await chooseType('match_exception');
  expect(dialog()?.textContent).toContain('Change the document type?');
  expect(dialog()?.textContent).toContain(
    "The rules use this document type's facts, so changing it removes them.",
  );
  await click(button(dialog()!, 'Cancel'));
  expect(dialog()).toBeNull();
  expect(typeTrigger().textContent).toContain(workflowTypeLabel('test_memo'));
  expect(ruleCount()).toBe(1);

  // Confirm changes the type and removes the rule.
  await chooseType('match_exception');
  await click(button(dialog()!, 'Change and remove rules'));
  expect(dialog()).toBeNull();
  expect(typeTrigger().textContent).toContain(workflowTypeLabel('match_exception'));
  expect(ruleCount()).toBe(0);
});

it('loads a restored version into a pristine editor, but preserves unsaved edits until confirmed', async () => {
  function RefreshableEditor() {
    const [version, setVersion] = useState(2);
    return (
      <>
        <button type="button" onClick={() => setVersion((v) => v + 1)}>
          Refresh version
        </button>
        <WorkflowEditor
          action={() => Promise.resolve(IDLE)}
          mode="version"
          documentType="test_memo"
          sourceVersion={version}
          initialSpec={withThreshold(String(version * 100))}
          submitLabel="Save"
          groupKeys={[]}
          users={null}
        />
      </>
    );
  }
  mounted = await mountForm(<RefreshableEditor />);
  const { container } = mounted;
  const button = (title: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === title) ?? null;
  const amount = () => {
    const label = [...container.querySelectorAll('label')].find(
      (l) => l.textContent?.trim() === 'Amount',
    );
    const input = label ? container.querySelector(`#${CSS.escape(label.htmlFor)}`) : null;
    if (!(input instanceof HTMLInputElement)) throw new Error('Missing amount');
    return input;
  };
  await click(button('Refresh version'));
  expect(amount().value).toBe('300.00');
  await selectAll(amount());
  await typeKeys(amount(), '900');
  await click(button('Refresh version'));
  expect(amount().value).toBe('900.00');
  expect(button('Save')).toHaveProperty('disabled', true);
  await click(button('Load latest version'));
  const confirm = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Discard edits',
  );
  await click(confirm ?? null);
  expect(amount().value).toBe('400.00');
  expect(button('Save')).toHaveProperty('disabled', false);
});
