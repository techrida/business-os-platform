'use server';

import {
  CreateLeavePolicyBodySchema,
  CreateLeaveTypeBodySchema,
  CreateLeaveYearBodySchema,
  ErrorBodySchema,
  LeaveYearBasisSchema,
  PeopleVersionBodySchema,
  UpdateLeaveTypeBodySchema,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { KEY_TAKEN } from '@/components/people/labels/leave';
import { putSetting } from '@/lib/api-admin';
import {
  activateLeaveType,
  addLeavePolicy,
  closeLeaveYear,
  confirmLeavePolicy,
  createLeaveType,
  createLeaveYear,
  retireLeaveType,
  updateLeaveType,
} from '@/lib/api-leave';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';

// Server Actions of Settings > People > Leave types (P7 unit H11). The section permission (leave.config.manage) is
// checked again on every action, because each one is its own request apart from the page that drew the form.

const PATH = '/settings/people/leave-types';
const MANAGE = 'manage leave types';
const POLICY_MISSING =
  'Add a rule in force today, with the days it earns, before activating this leave type.';
const RULE_OVERLAP =
  'This rule overlaps another rule. End the other rule first or start this one later.';
const YEAR_OVERLAP = 'This leave year overlaps another one.';
const CHECK_FORM = 'Check the form and try again.';

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};
const ticked = (formData: FormData, name: string): boolean => formData.get(name) === 'on';
const all = (formData: FormData, name: string): string[] =>
  formData.getAll(name).filter((v): v is string => typeof v === 'string');

/** The API's error code, when its body is the error envelope. */
function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('body' in error)) return undefined;
  return ErrorBodySchema.safeParse(error.body).data?.error.code;
}

/** A refused write as form state: one sentence (400 and 409 carry the API's own message). */
function refused(error: unknown, action: string, fields?: Record<string, string>): ActionState {
  return fail(describeError(error, action), fields);
}

const isId = (id: string): boolean => z.guid().safeParse(id).success;

function revalidate(id?: string): void {
  revalidatePath(PATH);
  if (id !== undefined) revalidatePath(`${PATH}/${id}`);
}

export async function createLeaveTypeAction(
  _p: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const fields = {
    key: text(formData, 'key'),
    name: text(formData, 'name'),
    paid: ticked(formData, 'paid') ? 'on' : '',
    sensitive: ticked(formData, 'sensitive') ? 'on' : '',
  };
  const parsed = CreateLeaveTypeBodySchema.safeParse({
    key: fields.key,
    name: fields.name,
    paid: fields.paid === 'on',
    sensitive: fields.sensitive === 'on',
  });
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      if (issue.path[0] === 'key')
        fieldErrors.key = 'Start with a lower-case letter; use lower-case letters, digits and _.';
      if (issue.path[0] === 'name') fieldErrors.name = 'Enter a name of up to 120 characters.';
    }
    return { ...fail('Check the highlighted fields.', fields), fieldErrors };
  }
  try {
    await createLeaveType(session, parsed.data);
  } catch (error) {
    if (codeOf(error) === 'leave_type_key_taken')
      return { ...fail(KEY_TAKEN, fields), fieldErrors: { key: KEY_TAKEN } };
    return refused(error, MANAGE, fields);
  }
  revalidate();
  return ok(`Added ${parsed.data.name}.`);
}

/** Also Confirm: a form with no name, paid or sensitive field sends an empty `type`. */
export async function updateLeaveTypeAction(
  _p: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const id = text(formData, 'id');
  const confirmOnly = !formData.has('name');
  const fields = confirmOnly
    ? {}
    : {
        name: text(formData, 'name'),
        paid: ticked(formData, 'paid') ? 'on' : '',
        sensitive: ticked(formData, 'sensitive') ? 'on' : '',
      };
  const parsed = UpdateLeaveTypeBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    type: confirmOnly
      ? {}
      : { name: fields.name, paid: fields.paid === 'on', sensitive: fields.sensitive === 'on' },
  });
  if (!isId(id) || !parsed.success) {
    const nameIssue = parsed.error?.issues.some((issue) => issue.path[1] === 'name') ?? false;
    const message = nameIssue ? 'Enter a name of up to 120 characters.' : CHECK_FORM;
    return { ...fail(message, fields), ...(nameIssue ? { fieldErrors: { name: message } } : {}) };
  }
  try {
    await updateLeaveType(session, id, parsed.data);
  } catch (error) {
    return refused(error, MANAGE, fields);
  }
  revalidate(id);
  return ok(confirmOnly ? 'Leave type confirmed.' : 'Leave type saved.');
}

/** An optional number field: empty is null, anything else a number (NaN is refused by the schema). */
const wholeOrNull = (value: string): number | null => (value === '' ? null : Number(value));
const daysOrNull = (value: string): string | null => (value === '' ? null : value);

const RULE_FIELD_MESSAGES: Readonly<Record<string, string>> = {
  effectiveFrom: 'Choose the first day.',
  effectiveTo: 'Choose a valid last day.',
  accrualMethod: 'Choose how days are earned.',
  accrualDays: 'Enter days like 1.5.',
  maxBalanceDays: 'Enter days like 1.5.',
  carryForwardCapDays: 'Enter days like 1.5.',
  negativeLimitDays: 'Enter days like 1.5.',
  carryForwardExpiryMonths: 'Enter whole months.',
  evidenceAfterDays: 'Enter whole days.',
  maxConsecutiveDays: 'Enter whole days.',
  eligibility: 'Enter whole days.',
};

export async function addRuleAction(_p: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const id = text(formData, 'id');
  const names = [
    'effectiveFrom',
    'effectiveTo',
    'accrualMethod',
    'accrualDays',
    'maxBalanceDays',
    'carryForwardCapDays',
    'carryForwardExpiryMonths',
    'minServiceDays',
    'negativeLimitDays',
    'evidenceAfterDays',
    'maxConsecutiveDays',
  ] as const;
  const fields: Record<string, string> = {};
  for (const name of names) fields[name] = text(formData, name);
  const genders = all(formData, 'genders');
  const employmentTypes = all(formData, 'employmentTypes');
  const flags = ['allowHalfDay', 'allowNegative', 'countNonWorkingDays', 'unpaidDeduction'];
  for (const flag of flags) fields[flag] = ticked(formData, flag) ? 'on' : '';
  fields.genders = genders.join(',');
  fields.employmentTypes = employmentTypes.join(',');

  const allowNegative = fields.allowNegative === 'on';
  const parsed = CreateLeavePolicyBodySchema.safeParse({
    expectedVersion: Number(text(formData, 'expectedVersion')),
    policy: {
      effectiveFrom: fields.effectiveFrom,
      effectiveTo: daysOrNull(fields.effectiveTo ?? ''),
      accrualMethod: fields.accrualMethod,
      accrualDays: daysOrNull(fields.accrualDays ?? ''),
      maxBalanceDays: daysOrNull(fields.maxBalanceDays ?? ''),
      carryForwardCapDays: daysOrNull(fields.carryForwardCapDays ?? ''),
      carryForwardExpiryMonths: wholeOrNull(fields.carryForwardExpiryMonths ?? ''),
      eligibility: {
        ...(genders.length > 0 ? { genders } : {}),
        ...(employmentTypes.length > 0 ? { employmentTypes } : {}),
        ...(fields.minServiceDays === '' ? {} : { minServiceDays: Number(fields.minServiceDays) }),
      },
      evidenceAfterDays: wholeOrNull(fields.evidenceAfterDays ?? ''),
      maxConsecutiveDays: wholeOrNull(fields.maxConsecutiveDays ?? ''),
      allowHalfDay: fields.allowHalfDay === 'on',
      allowNegative,
      negativeLimitDays: allowNegative ? daysOrNull(fields.negativeLimitDays ?? '') : null,
      countNonWorkingDays: fields.countNonWorkingDays === 'on',
      payrollImpact: fields.unpaidDeduction === 'on' ? 'unpaid_deduction' : 'none',
    },
  });
  if (!isId(id) || !parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error?.issues ?? []) {
      const name = String(issue.path[1] ?? '');
      const field = name === 'eligibility' ? String(issue.path[2] ?? '') : name;
      const message = RULE_FIELD_MESSAGES[name];
      if (message !== undefined && field !== '') fieldErrors[field] = message;
    }
    return { ...fail('Check the highlighted fields.', fields), fieldErrors };
  }
  try {
    await addLeavePolicy(session, id, parsed.data);
  } catch (error) {
    if (codeOf(error) === 'assignment_overlap') return fail(RULE_OVERLAP, fields);
    return refused(error, MANAGE, fields);
  }
  revalidate(id);
  return ok('Rule added. It shows Not confirmed until you confirm it.');
}

export async function confirmRuleAction(
  id: string,
  policyId: string,
  expectedVersion: number,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const body = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!isId(id) || !isId(policyId) || !body.success) return fail(CHECK_FORM);
  try {
    await confirmLeavePolicy(session, id, policyId, body.data);
  } catch (error) {
    return refused(error, MANAGE);
  }
  revalidate(id);
  return ok('Rule confirmed.');
}

export async function activateLeaveTypeAction(
  id: string,
  expectedVersion: number,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const body = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!isId(id) || !body.success) return fail(CHECK_FORM);
  try {
    await activateLeaveType(session, id, body.data);
  } catch (error) {
    if (codeOf(error) === 'leave_policy_missing') return fail(POLICY_MISSING);
    return refused(error, MANAGE);
  }
  revalidate(id);
  return ok('Leave type activated.');
}

export async function retireLeaveTypeAction(
  id: string,
  expectedVersion: number,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const body = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!isId(id) || !body.success) return fail(CHECK_FORM);
  try {
    await retireLeaveType(session, id, body.data);
  } catch (error) {
    return refused(error, MANAGE);
  }
  revalidate(id);
  return ok('Leave type retired.');
}

export async function saveYearBasisAction(
  _p: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const fields = { basis: text(formData, 'basis') };
  const basis = LeaveYearBasisSchema.safeParse(fields.basis);
  const version = text(formData, 'expectedVersion');
  if (!basis.success || (version !== '' && !/^\d+$/.test(version))) return fail(CHECK_FORM, fields);
  try {
    await putSetting(
      session,
      'people.leave.year_basis',
      basis.data,
      version === '' ? null : Number(version),
    );
  } catch (error) {
    return refused(error, 'change the leave year basis', fields);
  }
  revalidate();
  return ok('Leave year basis saved.');
}

export async function openLeaveYearAction(
  _p: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const fields = {
    label: text(formData, 'label'),
    startDate: text(formData, 'startDate'),
    endDate: text(formData, 'endDate'),
  };
  const parsed = CreateLeaveYearBodySchema.safeParse(fields);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      if (issue.path[0] === 'label') fieldErrors.label = 'Enter a label of up to 40 characters.';
      if (issue.path[0] === 'startDate') fieldErrors.startDate = 'Choose the first day.';
      if (issue.path[0] === 'endDate') fieldErrors.endDate = 'Choose the last day.';
    }
    return { ...fail('Check the highlighted fields.', fields), fieldErrors };
  }
  try {
    await createLeaveYear(session, parsed.data);
  } catch (error) {
    if (codeOf(error) === 'leave_year_overlap') return fail(YEAR_OVERLAP, fields);
    return refused(error, MANAGE, fields);
  }
  revalidate();
  return ok(`Leave year ${parsed.data.label} opened.`);
}

export async function closeLeaveYearAction(
  id: string,
  expectedVersion: number,
): Promise<ActionState> {
  const session = await requireSection('people.leave-types');
  const body = PeopleVersionBodySchema.safeParse({ expectedVersion });
  if (!isId(id) || !body.success) return fail(CHECK_FORM);
  try {
    await closeLeaveYear(session, id, body.data);
  } catch (error) {
    return refused(error, MANAGE);
  }
  revalidate();
  return ok('Leave year closed.');
}
