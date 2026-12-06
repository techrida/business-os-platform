import {
  CreateGlAccountBodySchema,
  RetireGlAccountBodySchema,
  SetGlAccountLinksBodySchema,
  SetGlAccountRolesBodySchema,
  UpdateGlAccountBodySchema,
  type CreateGlAccountBody,
  type RetireGlAccountBody,
  type SetGlAccountLinksBody,
  type SetGlAccountRolesBody,
  type UpdateGlAccountBody,
} from '@bos/contracts';
import { z } from 'zod';

/**
 * The chart of accounts forms, read from `FormData` and checked with the contract schemas before anything is sent.
 * Pure: no session, no API. A refusal names the form field it belongs to, in words for a person.
 */

type Errors = Record<string, string>;
type Parsed<T> = ({ ok: true } & T) | { ok: false; errors: Errors };

const MESSAGES: Errors = {
  code: 'Enter a code of up to 20 characters.',
  name: 'Enter a name of up to 160 characters.',
  type: 'Choose a type.',
  parentId: 'Choose a parent from the list.',
  isControl: 'A control account must be postable.',
  currency: 'Choose a currency from the list.',
  cashFlowTag: 'Choose a cash flow from the list.',
  effectiveFrom: 'Choose the date the account starts.',
  effectiveTo: 'Choose the date the account ends.',
  id: 'This form is incomplete. Reload the page and try again.',
  expectedVersion: 'This form is incomplete. Reload the page and try again.',
};

function text(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}

const orNull = (value: string): string | null => (value === '' ? null : value);

/** Maps each zod issue to its form field (the last string key of its path), first message per field. */
function errorsOf(issues: readonly z.core.$ZodIssue[]): Errors {
  const errors: Errors = {};
  for (const issue of issues) {
    const field = [...issue.path].reverse().find((p): p is string => typeof p === 'string');
    if (field !== undefined && errors[field] === undefined) {
      errors[field] = MESSAGES[field] ?? 'Check this field.';
    }
  }
  return errors;
}

/** The record id and the version the person was looking at; both come from hidden fields. */
function target(form: FormData): { id: string; expectedVersion: number } | { errors: Errors } {
  const id = text(form, 'id');
  const raw = text(form, 'expectedVersion');
  const expectedVersion = Number(raw);
  const errors: Errors = {};
  if (!z.guid().safeParse(id).success) errors.id = MESSAGES.id ?? '';
  if (raw === '' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    errors.expectedVersion = MESSAGES.expectedVersion ?? '';
  }
  return Object.keys(errors).length > 0 ? { errors } : { id, expectedVersion };
}

export function parseCreateAccount(form: FormData): Parsed<{ data: CreateGlAccountBody }> {
  const parsed = CreateGlAccountBodySchema.safeParse({
    code: text(form, 'code'),
    name: text(form, 'name'),
    type: text(form, 'type'),
    parentId: orNull(text(form, 'parentId')),
    isPostable: text(form, 'isPostable') === 'on',
    isControl: text(form, 'isControl') === 'on',
    currency: orNull(text(form, 'currency')),
    cashFlowTag: orNull(text(form, 'cashFlowTag')),
    effectiveFrom: text(form, 'effectiveFrom'),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: errorsOf(parsed.error.issues) };
}

export function parseUpdateAccount(
  form: FormData,
): Parsed<{ id: string; data: UpdateGlAccountBody }> {
  const at = target(form);
  if ('errors' in at) return { ok: false, errors: at.errors };
  const isPostable = text(form, 'isPostable') === 'on';
  const isControl = text(form, 'isControl') === 'on';
  const parsed = UpdateGlAccountBodySchema.safeParse({
    expectedVersion: at.expectedVersion,
    account: {
      name: text(form, 'name'),
      parentId: orNull(text(form, 'parentId')),
      isPostable,
      isControl,
      cashFlowTag: orNull(text(form, 'cashFlowTag')),
    },
  });
  const errors = parsed.success ? {} : errorsOf(parsed.error.issues);
  // The update body has no refine of its own; the API refuses the pair too.
  if (isControl && !isPostable) errors.isControl ??= MESSAGES.isControl ?? '';
  return parsed.success && Object.keys(errors).length === 0
    ? { ok: true, id: at.id, data: parsed.data }
    : { ok: false, errors };
}

export function parseRetireAccount(
  form: FormData,
): Parsed<{ id: string; data: RetireGlAccountBody }> {
  const at = target(form);
  if ('errors' in at) return { ok: false, errors: at.errors };
  const parsed = RetireGlAccountBodySchema.safeParse({
    expectedVersion: at.expectedVersion,
    effectiveTo: text(form, 'effectiveTo'),
  });
  return parsed.success
    ? { ok: true, id: at.id, data: parsed.data }
    : { ok: false, errors: errorsOf(parsed.error.issues) };
}

/**
 * One select per role named `role.<roleKey>`, beside a hidden `current.<roleKey>`. Only a role whose select differs
 * from its current account and names one is sent, starting on `rolesFrom`: a role row is never removed, only replaced.
 */
export function parseRoles(form: FormData): Parsed<{ data: SetGlAccountRolesBody }> {
  const effectiveFrom = text(form, 'rolesFrom');
  const roles: { roleKey: string; glAccountId: string; effectiveFrom: string }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('role.') || typeof value !== 'string' || value === '') continue;
    const roleKey = name.slice('role.'.length);
    if (value !== text(form, `current.${roleKey}`)) {
      roles.push({ roleKey, glAccountId: value, effectiveFrom });
    }
  }
  if (roles.length === 0)
    return { ok: false, errors: { rolesFrom: 'Choose at least one new account.' } };
  const parsed = SetGlAccountRolesBodySchema.safeParse({ roles });
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Errors = {};
  for (const issue of parsed.error.issues) {
    const [, index, field] = issue.path;
    const role = typeof index === 'number' ? roles[index] : undefined;
    if (field === 'effectiveFrom' || role === undefined) {
      errors.rolesFrom ??= 'Choose the date the new accounts start.';
    } else errors[`role.${role.roleKey}`] ??= 'Choose an account from the list.';
  }
  return { ok: false, errors };
}

/**
 * One select per owner row and purpose named `link.<ownerType>.<ownerId>.<purpose>`, beside a hidden
 * `currentLink.<same>`. A changed select is sent; an emptied one removes the link (`glAccountId: null`).
 */
export function parseLinks(form: FormData): Parsed<{ data: SetGlAccountLinksBody }> {
  const links: {
    ownerType: string;
    ownerId: string;
    purpose: string;
    glAccountId: string | null;
  }[] = [];
  const names: string[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('link.') || typeof value !== 'string') continue;
    const [ownerType = '', ownerId = '', ...rest] = name.slice('link.'.length).split('.');
    if (value === text(form, `currentLink.${name.slice('link.'.length)}`)) continue;
    links.push({ ownerType, ownerId, purpose: rest.join('.'), glAccountId: orNull(value) });
    names.push(name);
  }
  if (links.length === 0) return { ok: false, errors: { links: 'Change at least one link.' } };
  const parsed = SetGlAccountLinksBodySchema.safeParse({ links });
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Errors = {};
  for (const issue of parsed.error.issues) {
    const [, index] = issue.path;
    const name = typeof index === 'number' ? names[index] : undefined;
    errors[name ?? 'links'] ??= 'Choose an account from the list.';
  }
  return { ok: false, errors };
}
