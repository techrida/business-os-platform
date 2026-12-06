import { APPROVAL_FACTS, MEMO_APPROVER_DEFAULT_SPEC, WorkflowSpecSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import * as SEEDS from '../../../../../../../tools/seed-zitadel/src/workflow-specs';

import {
  describeCondition,
  describeStepTarget,
  emptyRule,
  emptySpecForm,
  formToSpec,
  headIssues,
  parseSpecJson,
  specToForm,
} from './spec-form';

// The shape of the seed's test_memo v1 (plan §6.2 U8), as the API stores it after parsing.
const seedSpec = WorkflowSpecSchema.parse({
  documentType: 'test_memo',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the memo',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'over-1-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '100000' },
      add: { id: 'management', kind: 'role', role: 'management', reason: 'Over NPR 1,00,000' },
      position: 'end',
      reason: 'Over NPR 1,00,000',
    },
    {
      id: 'over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because NPR equivalent exceeds 10,00,000',
      },
      position: { after: 'finance' },
      reason: 'Founder approval because NPR equivalent exceeds 10,00,000',
    },
  ],
});

describe('specToForm and formToSpec', () => {
  it('round-trips the seed spec without losing or changing anything', () => {
    const converted = specToForm(seedSpec);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    const built = formToSpec(converted.form);
    expect(built).toEqual({ ok: true, spec: seedSpec });
  });

  it('writes an existing numeric threshold as exact decimal text', () => {
    const spec = WorkflowSpecSchema.parse({
      ...seedSpec,
      rules: [
        {
          id: 'r',
          when: { field: 'amountNpr', op: 'gte', value: 500 },
          add: { id: 'm', kind: 'role', role: 'management', reason: 'x' },
          reason: 'x',
        },
      ],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error('should convert');
    const built = formToSpec(converted.form);
    expect(built.ok && built.spec.rules[0]?.when).toEqual({
      field: 'amountNpr',
      op: 'gte',
      value: '500',
    });
  });

  it('rejects a fractional paisa and keeps a valid amount as text', () => {
    const converted = specToForm(seedSpec);
    if (!converted.ok) throw new Error('should convert');
    const rule = converted.form.rules[0]!;
    rule.when = { field: 'amountNpr', op: 'gt', value: '1.005' };
    expect(formToSpec(converted.form)).toMatchObject({
      ok: false,
      issues: ['rules[1].when.value: Enter an amount with up to two decimal places.'],
    });
    rule.when = { field: 'amountNpr', op: 'gt', value: '1.01' };
    expect(formToSpec(converted.form)).toMatchObject({
      ok: true,
      spec: { rules: [{ when: { value: '1.01' } }, {}] },
    });
  });

  it('refuses a negative amount and says it must be zero or more', () => {
    const converted = specToForm(seedSpec);
    if (!converted.ok) throw new Error('should convert');
    converted.form.rules[0]!.when = { field: 'amountNpr', op: 'gt', value: '-100' };
    expect(formToSpec(converted.form)).toMatchObject({
      ok: false,
      issues: ['rules[1].when.value: Enter an amount of zero or more.'],
    });
  });

  it('reads a stored 100000.000 as 100000, so the round trip passes the amount check', () => {
    const spec = WorkflowSpecSchema.parse({
      ...seedSpec,
      rules: [
        { ...seedSpec.rules[0]!, when: { field: 'amountNpr', op: 'gt', value: '100000.000' } },
      ],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error('should convert');
    expect(converted.form.rules[0]!.when).toEqual({
      field: 'amountNpr',
      op: 'gt',
      value: '100000',
    });
    expect(formToSpec(converted.form)).toMatchObject({
      ok: true,
      spec: { rules: [{ when: { value: '100000' } }] },
    });
  });

  it('keeps a rule the builder cannot show as advanced text and saves it unchanged', () => {
    const nested = WorkflowSpecSchema.parse({
      ...seedSpec,
      rules: [
        {
          id: 'both',
          when: {
            all: [
              { field: 'amountNpr', op: 'gt', value: '1' },
              { field: 'currency', op: 'eq', value: 'USD' },
            ],
          },
          add: { id: 'm', kind: 'role', role: 'management', reason: 'x' },
          reason: 'x',
        },
        {
          id: 'currency',
          when: { field: 'currency', op: 'in', value: ['USD', 'INR'] },
          add: { id: 'f', kind: 'role', role: 'founder', reason: 'x' },
          reason: 'x',
        },
      ],
    });
    const converted = specToForm(nested);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    const currency = 'the fact "currency" is not in the fact list of this document type';
    expect(converted.form.rules[0]!.advancedWhen).toBe(
      JSON.stringify(nested.rules[0]!.when, null, 2),
    );
    expect(converted.form.rules[0]!.advancedReason).toBe(currency);
    expect(converted.form.rules[1]!.advancedReason).toBe(currency);
    expect(formToSpec(converted.form)).toEqual({ ok: true, spec: nested });
  });

  it('supports group and user steps', () => {
    const spec = WorkflowSpecSchema.parse({
      ...seedSpec,
      steps: [
        { id: 'g', kind: 'group', group: 'ops', reason: 'x' },
        { id: 'u', kind: 'user', user: '11111111-1111-4111-8111-111111111111', reason: 'y' },
      ],
      rules: [],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error('should convert');
    expect(converted.form.steps.map((s) => s.target)).toEqual([
      'ops',
      '11111111-1111-4111-8111-111111111111',
    ]);
    expect(formToSpec(converted.form)).toEqual({ ok: true, spec });
  });

  it('round-trips a department_head step with its fallback role, as a step and as a rule step', () => {
    const spec = WorkflowSpecSchema.parse({
      ...seedSpec,
      steps: [
        { id: 'head', kind: 'department_head', fallbackRole: 'management', reason: 'Head signs' },
        { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance approves' },
      ],
      rules: [
        {
          id: 'big',
          when: { field: 'amountNpr', op: 'gt', value: '100000' },
          add: { id: 'big-head', kind: 'department_head', reason: 'Head again' },
          position: 'end',
          reason: 'Big',
        },
      ],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error('should convert');
    expect(converted.form.steps[0]).toMatchObject({
      kind: 'department_head',
      target: 'management',
    });
    // The schema fills in operations_head when the spec names no fallback.
    expect(converted.form.rules[0]?.step).toMatchObject({
      kind: 'department_head',
      target: 'operations_head',
    });
    const built = formToSpec(converted.form);
    expect(built).toEqual({ ok: true, spec });
    if (!built.ok) return;
    expect(built.spec.steps[0]).toEqual({
      id: 'head',
      kind: 'department_head',
      fallbackRole: 'management',
      reason: 'Head signs',
    });
    expect(built.spec.steps[0]).not.toHaveProperty('department_head');
  });

  it('builds a department_head step from the form with no target typed in', () => {
    const form = emptySpecForm('test_memo');
    form.steps = [
      { id: 'head', kind: 'department_head', target: 'operations_head', reason: 'Head signs' },
    ];
    const built = formToSpec(form);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.spec.steps[0]).toMatchObject({
      kind: 'department_head',
      fallbackRole: 'operations_head',
    });
  });

  it('keeps a spec with a stray field on a department_head step in JSON', () => {
    const converted = specToForm({
      ...seedSpec,
      steps: [
        {
          id: 'head',
          kind: 'department_head',
          fallbackRole: 'operations_head',
          role: 'finance',
          reason: 'x',
        },
      ],
      rules: [],
    });
    expect(converted.ok).toBe(false);
    if (converted.ok) return;
    expect(converted.reasons[0]).toContain('role');
  });

  it('describes a department_head step for the read-only view', () => {
    expect(
      describeStepTarget({
        id: 'head',
        kind: 'department_head',
        fallbackRole: 'management',
        reason: 'x',
      }),
    ).toBe('department head (falls back to Management)');
  });
});

describe('emptySpecForm', () => {
  it('starts from the built-in default times when none are given', () => {
    const form = emptySpecForm('test_memo');
    expect([form.remindAfterHours, form.escalateAfterHours, form.escalateRole]).toEqual([
      '24',
      '72',
      'founder',
    ]);
  });

  it('starts from the saved default times it is given', () => {
    const form = emptySpecForm('test_memo', {
      remindAfterHours: 8,
      escalateAfterHours: 36,
      escalateTo: { role: 'management' },
    });
    expect([form.remindAfterHours, form.escalateAfterHours, form.escalateRole]).toEqual([
      '8',
      '36',
      'management',
    ]);
  });
});

describe('formToSpec validation', () => {
  it('reports readable issues for an empty reason and a bad SLA', () => {
    const form = emptySpecForm('test_memo');
    form.escalateAfterHours = '10';
    const built = formToSpec(form);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.issues.some((i) => i.startsWith('steps[1].reason'))).toBe(true);
    expect(built.issues.some((i) => i.includes('later than remindAfterHours'))).toBe(true);
  });

  it('new rows get ids that do not clash with existing steps', () => {
    const form = emptySpecForm('test_memo');
    const rule = emptyRule(
      form.steps.map((s) => s.id),
      0,
    );
    expect(rule.id).toBe('rule-1');
    expect(form.steps.map((s) => s.id)).not.toContain(rule.step.id);
  });
});

describe('parseSpecJson', () => {
  it('accepts a valid spec and rejects broken JSON and an invalid spec', () => {
    expect(parseSpecJson(JSON.stringify(seedSpec))).toEqual({ ok: true, spec: seedSpec });
    expect(parseSpecJson('{').ok).toBe(false);
    const bad = parseSpecJson(
      '{"documentType":"x","steps":[{"id":"a","kind":"role","reason":"r"}]}',
    );
    expect(bad.ok).toBe(false);
  });
});

describe('describeCondition', () => {
  it('prints leaves and nested groups in plain words', () => {
    expect(describeCondition({ field: 'amountNpr', op: 'gt', value: '100000' })).toBe(
      'amountNpr > 100000',
    );
    expect(
      describeCondition({
        any: [
          { field: 'currency', op: 'in', value: ['USD', 'INR'] },
          { all: [{ field: 'amountNpr', op: 'lte', value: 5 }] },
        ],
      }),
    ).toBe('(currency in [USD, INR] or (amountNpr <= 5))');
  });
});

describe('describeStepTarget', () => {
  it('uses names for people and groups and never exposes a missing target id', () => {
    const user = { id: 'review', kind: 'user' as const, user: 'opaque-user', reason: 'Review' };
    const group = { id: 'review', kind: 'group' as const, group: 'opaque-group', reason: 'Review' };
    expect(describeStepTarget(user, { 'opaque-user': 'Mina' })).toBe('Person: Mina');
    expect(describeStepTarget(group, {}, { 'opaque-group': 'Reviewers' })).toBe('Group: Reviewers');
    expect(describeStepTarget(user)).toBe('Person: Name unavailable');
    expect(describeStepTarget(group)).toBe('Group: Name unavailable');
  });

  it('keeps the incoming role label alongside the department-head fallback label', () => {
    expect(
      describeStepTarget({ id: 'review', kind: 'role', role: 'finance', reason: 'Review' }),
    ).toBe('Role: Finance');
    expect(describeStepTarget({ id: 'head', kind: 'department_head', reason: 'Review' })).toBe(
      'department head (falls back to Operations Head)',
    );
  });
});

describe('the seeded Memo approver workflow (F1-Q9)', () => {
  it('opens in the form, so Settings > Workflows edits it without the JSON editor', () => {
    const converted = specToForm(WorkflowSpecSchema.parse(MEMO_APPROVER_DEFAULT_SPEC));
    expect(converted.ok).toBe(true);
  });
});

// The tax_invoice routes (F1-Q30), copied word for word: the original from migration 0110's `v_old`, the new one
// from tools/seed-zitadel/src/db-seed.ts TAX_INVOICE_WORKFLOW_SPEC and migration 0110's `v_new`. The workspace does
// not depend on the seed package, so they are not imported; keep them in step with those two files.
const ORIGINAL_TAX_INVOICE_WORKFLOW_SPEC = {
  documentType: 'tax_invoice',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the tax invoice',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
const TAX_INVOICE_WORKFLOW_SPEC = {
  documentType: 'tax_invoice',
  steps: [],
  rules: [
    {
      id: 'manual-invoice',
      when: { field: 'fromSchedule', op: 'eq', value: false },
      add: {
        id: 'accountant',
        kind: 'role',
        role: 'accountant',
        reason: 'Accountant checks a manual tax invoice',
      },
      position: 'end',
      reason: 'Accountant check: a manual invoice, not from an approved billing schedule',
    },
    {
      id: 'finance-approves',
      when: { field: 'kind', op: 'eq', value: 'tax_invoice' },
      add: {
        id: 'finance',
        kind: 'role',
        role: 'finance',
        reason: 'Finance approves every tax invoice',
      },
      position: 'end',
      reason: 'Finance approves every tax invoice',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

describe('the tax invoice route (U23-Q4, F1-Q30)', () => {
  it.each([
    ['the original route', ORIGINAL_TAX_INVOICE_WORKFLOW_SPEC],
    ['the route from migration 0110', TAX_INVOICE_WORKFLOW_SPEC],
  ])('%s opens in the form and saves back identical', (_name, raw) => {
    const converted = specToForm(WorkflowSpecSchema.parse(raw));
    if (!converted.ok) throw new Error(converted.reasons.join('; '));
    const built = formToSpec(converted.form);
    if (!built.ok) throw new Error(built.issues.join('; '));
    expect(built.spec).toEqual(raw);
    // Byte for byte, so a boolean false never comes back as the text "false".
    expect(JSON.stringify(built.spec)).toBe(JSON.stringify(raw));
  });

  it('shows the billing-schedule and document-type conditions as facts, not as amounts', () => {
    const converted = specToForm(WorkflowSpecSchema.parse(TAX_INVOICE_WORKFLOW_SPEC));
    if (!converted.ok) throw new Error('should convert');
    expect(converted.form.steps).toEqual([]);
    expect(converted.form.rules.map((r) => r.when)).toEqual([
      { field: 'fromSchedule', op: 'eq', value: false },
      { field: 'kind', op: 'eq', value: 'tax_invoice' },
    ]);
    expect(converted.form.rules.map((r) => r.advancedWhen)).toEqual([null, null]);
  });

  it('writes a changed billing-schedule condition as a boolean', () => {
    const converted = specToForm(WorkflowSpecSchema.parse(TAX_INVOICE_WORKFLOW_SPEC));
    if (!converted.ok) throw new Error('should convert');
    const [manual, every] = converted.form.rules;
    if (!manual || !every) throw new Error('two rules');
    const built = formToSpec({
      ...converted.form,
      rules: [{ ...manual, when: { field: 'fromSchedule', op: 'eq', value: true } }, every],
    });
    expect(built.ok && built.spec.rules[0]?.when).toEqual({
      field: 'fromSchedule',
      op: 'eq',
      value: true,
    });
  });

  it.each([
    [
      'fromSchedule compared with the text "false"',
      { field: 'fromSchedule', op: 'eq', value: 'false' },
    ],
    ['kind compared with a number', { field: 'kind', op: 'eq', value: 1 }],
    ['a field the fact list does not have', { field: 'customerTier', op: 'eq', value: 'gold' }],
    ['kind with a value that is not a document type', { field: 'kind', op: 'eq', value: 'memo' }],
  ])('marks a rule on %s as advanced', (_name, when) => {
    const spec = WorkflowSpecSchema.parse({
      ...TAX_INVOICE_WORKFLOW_SPEC,
      rules: [{ ...TAX_INVOICE_WORKFLOW_SPEC.rules[0], when }],
    });
    const converted = specToForm(spec);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.form.rules[0]!.advancedWhen).not.toBeNull();
    expect(converted.form.rules[0]!.advancedReason).toContain(`"${when.field}"`);
  });

  it.each([
    ['fromSchedule with neq', { field: 'fromSchedule', op: 'neq', value: false }],
    ['kind with in', { field: 'kind', op: 'in', value: ['tax_invoice'] }],
    ['kind with neq', { field: 'kind', op: 'neq', value: 'credit_note' }],
    ['currency', { field: 'currency', op: 'eq', value: 'USD' }],
  ])('shows a rule on %s in the builder', (_name, when) => {
    const spec = WorkflowSpecSchema.parse({
      ...TAX_INVOICE_WORKFLOW_SPEC,
      rules: [{ ...TAX_INVOICE_WORKFLOW_SPEC.rules[0], when }],
    });
    const converted = specToForm(spec);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.form.rules[0]!.advancedWhen).toBeNull();
  });

  it('starts a new rule from the first fact the document type sends', () => {
    expect(emptyRule([], 0, APPROVAL_FACTS['test_memo'] ?? []).when).toEqual({
      field: 'amountNpr',
      op: 'gt',
      value: '',
    });
    expect(emptyRule([], 0, []).advancedWhen).not.toBeNull();
  });
});

describe('a fact_user step (the timesheet Project Manager stage)', () => {
  const spec = WorkflowSpecSchema.parse({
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
    distinctApprovers: true,
  });

  it('opens in the form and saves back identical', () => {
    const converted = specToForm(spec);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(converted.form.steps[1]).toEqual({
      id: 'project_manager',
      kind: 'fact_user',
      target: '',
      fallbackRoles: ['operations_head', 'management'],
      fact: 'projectManagerUserId',
      reason: 'Project Manager',
    });
    expect(formToSpec(converted.form)).toEqual({ ok: true, spec });
  });

  it('names the fact and the fallback order in the summary', () => {
    expect(describeStepTarget(spec.steps[1]!)).toBe(
      'Person named by projectManagerUserId (falls back to Operations Head, then Management)',
    );
    expect(describeStepTarget(spec.steps[0]!)).toBe(
      'department head (falls back to Operations Head, then Management)',
    );
  });
});

describe('the seeded workflows (AC-3, AC-4)', () => {
  it.each([...Object.entries(SEEDS), ['MEMO_APPROVER_DEFAULT_SPEC', MEMO_APPROVER_DEFAULT_SPEC]])(
    'every seeded workflow opens in the builder and saves back identical (%s)',
    (_name, raw) => {
      const spec = WorkflowSpecSchema.parse(raw);
      const converted = specToForm(spec);
      if (!converted.ok) throw new Error(converted.reasons.join('; '));
      expect(formToSpec(converted.form)).toEqual({ ok: true, spec });
    },
  );
});

describe('advanced conditions and person steps', () => {
  it('an advanced condition with broken JSON is refused with a plain sentence', () => {
    const converted = specToForm(seedSpec);
    if (!converted.ok) throw new Error('should convert');
    converted.form.rules[0]!.advancedWhen = '{';
    const built = formToSpec(converted.form);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.issues).toContain('rules[1].when: The advanced condition is not valid JSON.');
  });

  it('a money fact other than the amount is checked before saving', () => {
    const spec = WorkflowSpecSchema.parse({
      documentType: 'quotation_version',
      steps: [seedSpec.steps[0]],
      rules: [
        {
          id: 'disc',
          when: { field: 'discountAmountNpr', op: 'gt', value: '5000' },
          add: { id: 'm', kind: 'role', role: 'management', reason: 'x' },
          reason: 'x',
        },
      ],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error('should convert');
    converted.form.rules[0]!.when = { field: 'discountAmountNpr', op: 'gt', value: '1.005' };
    expect(formToSpec(converted.form)).toMatchObject({
      ok: false,
      issues: ['rules[1].when.value: Enter an amount with up to two decimal places.'],
    });
  });

  it('a person step and an ordered fallback list round-trip, also as a rule step', () => {
    const spec = WorkflowSpecSchema.parse({
      documentType: 'timesheet_entry',
      steps: [
        {
          id: 'head',
          kind: 'department_head',
          fallbackRoles: ['operations_head', 'management'],
          reason: 'Head',
        },
      ],
      rules: [
        {
          id: 'big',
          when: { field: 'hours', op: 'gt', value: '40' },
          add: {
            id: 'pm',
            kind: 'fact_user',
            fact: 'projectManagerUserId',
            fallbackRoles: ['management'],
            reason: 'PM',
          },
          reason: 'Long week',
        },
      ],
    });
    const converted = specToForm(spec);
    if (!converted.ok) throw new Error(converted.reasons.join('; '));
    expect(converted.form.steps[0]).toEqual({
      id: 'head',
      kind: 'department_head',
      target: 'operations_head',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Head',
    });
    expect(converted.form.rules[0]!.step.fact).toBe('projectManagerUserId');
    expect(formToSpec(converted.form)).toEqual({ ok: true, spec });
  });

  it('a person step whose fact is not in the list still opens and saves back', () => {
    const spec = WorkflowSpecSchema.parse({
      documentType: 'test_memo',
      steps: [
        {
          id: 'rev',
          kind: 'fact_user',
          fact: 'reviewerUserId',
          fallbackRoles: ['finance'],
          reason: 'Reviewer',
        },
      ],
      rules: [],
    });
    const converted = specToForm(spec);
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    expect(formToSpec(converted.form)).toEqual({ ok: true, spec });
  });
});

describe('headIssues', () => {
  it.each([
    [
      { mode: 'create' as const, name: '', key: '', documentType: '' },
      {
        name: 'Enter a name.',
        key: 'Use lowercase letters, digits, _ . - (start with a letter, max 64).',
        documentType: 'Choose a document type.',
      },
    ],
    [{ mode: 'create' as const, name: 'Memo', key: 'memo', documentType: 'test_memo' }, {}],
    [{ mode: 'version' as const, name: '', key: '', documentType: 'test_memo' }, {}],
  ])(
    'headIssues names the empty name, a bad key and a missing document type: %j',
    (row, expected) => {
      expect(headIssues(row)).toEqual(expected);
    },
  );
});
