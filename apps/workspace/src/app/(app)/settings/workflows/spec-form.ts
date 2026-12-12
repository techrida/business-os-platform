// Converts between the workflow editor's form state and a WorkflowSpec. Serves the NFR "approvals are
// auditable": whatever the form builds is validated with WorkflowWriteSpecSchema before it is sent. A condition
// the rule builder cannot show is kept as JSON text in its rule ("advanced"), and a step the form cannot show
// sends the whole spec to the JSON editor, so saving a draft never drops or changes a rule.
import {
  APPROVAL_FACTS,
  DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE,
  ROLE_KEYS,
  SETTING_DEFAULTS,
  WorkflowWriteSpecSchema,
  type ApprovalFact,
  type Condition,
  type RoleKey,
  type StepKind,
  type StepSpec,
  type WorkflowSpec,
} from '@bos/contracts';

import {
  conditionFits,
  conditionValueIssues,
  newLeaf,
  normalizeCondition,
  type ConditionIssue,
} from './condition-form';
import { roleLabel } from './labels';

/** A workflow key: what the API accepts (apps/api/src/modules/approvals/admin-workflows.controller.ts:40-42). */
export const WORKFLOW_KEY_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
export const WORKFLOW_KEY_MESSAGE =
  'Use lowercase letters, digits, _ . - (start with a letter, max 64).';

/** The editor fields above the steps whose problems show on the field itself. */
export type HeadField = 'name' | 'key' | 'documentType';

/** The problems of the name, key and document type, checked before the spec. */
export function headIssues(input: {
  mode: 'create' | 'version';
  name: string;
  key: string;
  documentType: string;
}): Partial<Record<HeadField, string>> {
  const out: Partial<Record<HeadField, string>> = {};
  if (input.mode === 'create') {
    if (input.name.trim() === '') out.name = 'Enter a name.';
    if (!WORKFLOW_KEY_PATTERN.test(input.key.trim())) out.key = WORKFLOW_KEY_MESSAGE;
  }
  if (input.documentType.trim() === '') out.documentType = 'Choose a document type.';
  return out;
}

/** The field of the placeholder condition a new rule gets when its document type sends no fact the builder can test. */
export const THRESHOLD_FIELD = 'amountNpr';

/** The most fallback roles a step may list (StepSpecSchema, packages/contracts/src/approvals.ts:77-84). */
export const MAX_FALLBACK_ROLES = 4;

export interface StepForm {
  id: string;
  kind: StepKind;
  /** The role key, group key or user id, depending on `kind`; a department head's single fallback role. '' for fact_user. */
  target: string;
  /**
   * department_head: set when the saved step lists `fallbackRoles` (then `target` is its first role); unset when it
   * names one `fallbackRole`. fact_user: always set.
   */
  fallbackRoles?: RoleKey[] | undefined;
  /** fact_user only: the request fact that names the approver. */
  fact?: string | undefined;
  reason: string;
}

export interface RuleForm {
  id: string;
  /** The condition the rule builder edits. Not used while `advancedWhen` is not null. */
  when: Condition;
  /** The condition as JSON text when the builder cannot show it ("advanced"); null when the builder shows `when`. */
  advancedWhen: string | null;
  /** Why the builder cannot show it; '' when `advancedWhen` is null. */
  advancedReason: string;
  step: StepForm;
  /** Id of the step this one goes after; '' means at the end. */
  afterStepId: string;
  reason: string;
}

export interface SpecForm {
  documentType: string;
  distinctApprovers: boolean;
  remindAfterHours: string;
  escalateAfterHours: string;
  escalateRole: RoleKey;
  steps: StepForm[];
  rules: RuleForm[];
}

export type FormConversion = { ok: true; form: SpecForm } | { ok: false; reasons: string[] };
export type SpecBuild = { ok: true; spec: WorkflowSpec } | { ok: false; issues: string[] };

/** The kinds whose target is a field of the same name on the step. */
const NAMED_KINDS = ['role', 'group', 'user'] as const;

export function nextId(prefix: string, taken: readonly string[]): string {
  let n = taken.length + 1;
  while (taken.includes(`${prefix}-${n}`)) n += 1;
  return `${prefix}-${n}`;
}

export function emptyStep(taken: readonly string[]): StepForm {
  return { id: nextId('step', taken), kind: 'role', target: ROLE_KEYS[0], reason: '' };
}

export function emptyRule(
  taken: readonly string[],
  ruleCount: number,
  facts: readonly ApprovalFact[] = [],
): RuleForm {
  const id = nextId(
    'rule',
    Array.from({ length: ruleCount }, (_, i) => `rule-${i + 1}`),
  );
  const stepId = taken.includes(`${id}-step`) ? nextId(`${id}-step`, taken) : `${id}-step`;
  const leaf = newLeaf(facts);
  const fallback: Condition = { field: THRESHOLD_FIELD, op: 'gt', value: '' };
  return {
    id,
    ...(leaf !== null
      ? { when: leaf, advancedWhen: null, advancedReason: '' }
      : {
          when: fallback,
          advancedWhen: JSON.stringify(fallback, null, 2),
          advancedReason: 'This document type sends no facts the builder can test.',
        }),
    step: { id: stepId, kind: 'role', target: 'management', reason: '' },
    afterStepId: '',
    reason: '',
  };
}

/**
 * A new workflow starts from the saved default reminder and escalation times (`approvals.sla_defaults`),
 * so what the form shows is what a workflow that sets no times of its own would get. The built-in
 * default stands in when the saved value could not be read.
 */
export function emptySpecForm(
  documentType = '',
  sla: WorkflowSpec['sla'] = SETTING_DEFAULTS['approvals.sla_defaults'],
): SpecForm {
  return {
    documentType,
    distinctApprovers: true,
    remindAfterHours: String(sla.remindAfterHours),
    escalateAfterHours: String(sla.escalateAfterHours),
    escalateRole: sla.escalateTo.role,
    steps: [emptyStep([])],
    rules: [],
  };
}

function stepToForm(step: StepSpec): StepForm | string {
  // A step that carries a field for another kind would lose it in the form.
  const stray: string[] = NAMED_KINDS.filter((k) => k !== step.kind && step[k] !== undefined);
  if (step.kind !== 'department_head' && step.fallbackRole !== undefined) {
    stray.push('fallbackRole');
  }
  if (stray.length > 0) return `step "${step.id}" also sets ${stray.join(', ')}`;
  if (step.kind === 'fact_user') {
    return {
      id: step.id,
      kind: 'fact_user',
      target: '',
      fallbackRoles: [...(step.fallbackRoles ?? [])],
      fact: step.fact ?? '',
      reason: step.reason,
    };
  }
  if (step.kind === 'department_head' && step.fallbackRoles !== undefined) {
    return {
      id: step.id,
      kind: step.kind,
      target: step.fallbackRoles[0] ?? DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE,
      fallbackRoles: [...step.fallbackRoles],
      reason: step.reason,
    };
  }
  const target =
    step.kind === 'department_head'
      ? (step.fallbackRole ?? DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE)
      : (step[step.kind] ?? '');
  return { id: step.id, kind: step.kind, target, reason: step.reason };
}

/** Whether the spec fits the form without loss. If not, `reasons` says why (shown above the JSON). */
export function specToForm(
  spec: WorkflowSpec,
  facts: readonly ApprovalFact[] = APPROVAL_FACTS[spec.documentType] ?? [],
): FormConversion {
  const reasons: string[] = [];
  const steps: StepForm[] = [];
  for (const s of spec.steps) {
    const converted = stepToForm(s);
    if (typeof converted === 'string') reasons.push(converted);
    else steps.push(converted);
  }

  const rules: RuleForm[] = [];
  for (const r of spec.rules) {
    const step = stepToForm(r.add);
    if (typeof step === 'string') {
      reasons.push(`rule "${r.id}": ${step}`);
      continue;
    }
    const why = conditionFits(r.when, facts);
    rules.push({
      id: r.id,
      when: why === null ? normalizeCondition(r.when, facts) : r.when,
      advancedWhen: why === null ? null : JSON.stringify(r.when, null, 2),
      advancedReason: why ?? '',
      step,
      afterStepId: r.position === 'end' ? '' : r.position.after,
      reason: r.reason,
    });
  }

  if (reasons.length > 0) return { ok: false, reasons };
  return {
    ok: true,
    form: {
      documentType: spec.documentType,
      distinctApprovers: spec.distinctApprovers,
      remindAfterHours: String(spec.sla.remindAfterHours),
      escalateAfterHours: String(spec.sla.escalateAfterHours),
      escalateRole: spec.sla.escalateTo.role,
      steps,
      rules,
    },
  };
}

function formatIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string[] {
  return issues.map((i) => {
    const where = i.path
      .map((p, n) => (typeof p === 'number' ? `[${p + 1}]` : n === 0 ? String(p) : `.${String(p)}`))
      .join('');
    return where === '' ? i.message : `${where}: ${i.message}`;
  });
}

/**
 * The step object handed to the schema. A department_head step names no person or group, only the role or roles it
 * falls back to; a fact_user step names its fact and its fallback roles.
 */
function stepFromForm(s: StepForm): Record<string, unknown> {
  const id = s.id.trim();
  const reason = s.reason.trim();
  if (s.kind === 'department_head') {
    return s.fallbackRoles !== undefined
      ? { id, kind: s.kind, fallbackRoles: s.fallbackRoles, reason }
      : { id, kind: s.kind, fallbackRole: s.target.trim(), reason };
  }
  if (s.kind === 'fact_user') {
    return {
      id,
      kind: s.kind,
      fact: (s.fact ?? '').trim(),
      fallbackRoles: s.fallbackRoles ?? [],
      reason,
    };
  }
  return { id, kind: s.kind, [s.kind]: s.target.trim(), reason };
}

/** Builds the spec from the form and validates it; the issues are worded for the admin. */
export function formToSpec(
  form: SpecForm,
  facts: readonly ApprovalFact[] = APPROVAL_FACTS[form.documentType.trim()] ?? [],
): SpecBuild {
  const textIssues: string[] = [];
  const whens: unknown[] = form.rules.map((r, i) => {
    if (r.advancedWhen === null) return r.when;
    try {
      return JSON.parse(r.advancedWhen) as unknown;
    } catch {
      textIssues.push(`rules[${i + 1}].when: The advanced condition is not valid JSON.`);
      return {};
    }
  });
  const draft = {
    documentType: form.documentType.trim(),
    steps: form.steps.map(stepFromForm),
    rules: form.rules.map((r, i) => ({
      id: r.id.trim(),
      when: whens[i],
      add: stepFromForm(r.step),
      position: r.afterStepId.trim() === '' ? 'end' : { after: r.afterStepId.trim() },
      reason: r.reason.trim(),
    })),
    distinctApprovers: form.distinctApprovers,
    sla: {
      remindAfterHours: Number(form.remindAfterHours),
      escalateAfterHours: Number(form.escalateAfterHours),
      escalateTo: { role: form.escalateRole },
    },
  };
  const parsed = WorkflowWriteSpecSchema.safeParse(draft);
  const valueIssues: ConditionIssue[] = form.rules.flatMap((r, i) =>
    r.advancedWhen === null ? conditionValueIssues(r.when, facts, ['rules', i, 'when']) : [],
  );
  // The Set drops the duplicate an amountNpr value produces in both checks.
  const issues = [
    ...new Set([
      ...textIssues,
      ...(parsed.success ? [] : formatIssues(parsed.error.issues)),
      ...formatIssues(valueIssues),
    ]),
  ];
  if (issues.length > 0 || !parsed.success) return { ok: false, issues };
  return { ok: true, spec: parsed.data };
}

/** The advanced editor: text in, validated spec out. */
export function parseSpecJson(text: string): SpecBuild {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, issues: ['The text is not valid JSON.'] };
  }
  const parsed = WorkflowWriteSpecSchema.safeParse(json);
  return parsed.success
    ? { ok: true, spec: parsed.data }
    : { ok: false, issues: formatIssues(parsed.error.issues) };
}

// ---------------------------------------------------------------------------------------------
// Plain-language text for read-only views
// ---------------------------------------------------------------------------------------------

const OP_SYMBOL: Record<string, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  eq: '=',
  neq: '!=',
  in: 'in',
};

export function describeCondition(c: Condition): string {
  if ('all' in c) return `(${c.all.map(describeCondition).join(' and ')})`;
  if ('any' in c) return `(${c.any.map(describeCondition).join(' or ')})`;
  const value = Array.isArray(c.value) ? `[${c.value.join(', ')}]` : String(c.value);
  return `${c.field} ${OP_SYMBOL[c.op] ?? c.op} ${value}`;
}

export function describeStepTarget(
  step: StepSpec,
  people: Record<string, string> = {},
  groups: Record<string, string> = {},
): string {
  const fallback =
    step.fallbackRoles?.map((r) => roleLabel(r)).join(', then ') ??
    roleLabel(step.fallbackRole ?? DEFAULT_DEPARTMENT_HEAD_FALLBACK_ROLE);
  if (step.kind === 'department_head') return `department head (falls back to ${fallback})`;
  if (step.kind === 'fact_user') {
    return `Person named by ${step.fact ?? '(missing)'} (falls back to ${fallback})`;
  }
  if (step.kind === 'user') return `Person: ${people[step.user ?? ''] ?? 'Name unavailable'}`;
  if (step.kind === 'group') return `Group: ${groups[step.group ?? ''] ?? 'Name unavailable'}`;
  return `Role: ${step.role === undefined ? '(missing)' : roleLabel(step.role)}`;
}
