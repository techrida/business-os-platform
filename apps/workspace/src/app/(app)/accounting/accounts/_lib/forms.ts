import {
  CreateGlAccountBodySchema,
  UpdateGlAccountBodySchema,
  RetireGlAccountBodySchema,
  SetGlAccountRolesBodySchema,
  SetGlAccountLinksBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

type Result<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };
const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};
const messages: Record<string, string> = {
  code: 'Enter a code of up to 20 characters.',
  name: 'Enter a name of up to 160 characters.',
  effectiveFrom: 'Choose the date the account starts.',
  isControl: 'A control account must be postable.',
  effectiveTo: 'Choose the date the account ends.',
};
function parse<T>(schema: z.ZodType<T>, value: unknown): Result<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const name = String(issue.path[0] === 'account' ? issue.path[1] : (issue.path[0] ?? 'form'));
    errors[name] = messages[name] ?? issue.message;
  }
  return { ok: false, errors };
}
function fields(form: FormData) {
  return {
    name: text(form, 'name'),
    parentId: text(form, 'parentId') || null,
    isPostable: text(form, 'isPostable') === 'on',
    isControl: text(form, 'isControl') === 'on',
    cashFlowTag: text(form, 'cashFlowTag') || null,
  };
}
export function parseCreateAccount(form: FormData) {
  return parse(CreateGlAccountBodySchema, {
    ...fields(form),
    code: text(form, 'code'),
    type: text(form, 'type'),
    currency: text(form, 'currency') || null,
    effectiveFrom: text(form, 'effectiveFrom'),
  });
}
export function parseRecordVersion(form: FormData) {
  return parse(z.object({ id: z.guid(), expectedVersion: z.number().int().min(1) }), {
    id: text(form, 'id'),
    expectedVersion: Number(text(form, 'expectedVersion')),
  });
}
export function parseUpdateAccount(form: FormData) {
  const record = parseRecordVersion(form);
  if (!record.ok) return record;
  const account = fields(form);
  if (account.isControl && !account.isPostable)
    return { ok: false as const, errors: { isControl: messages.isControl! } };
  const parsed = parse(UpdateGlAccountBodySchema, {
    expectedVersion: record.data.expectedVersion,
    account,
  });
  return parsed.ok ? { ...parsed, id: record.data.id } : parsed;
}
export function parseRetireAccount(form: FormData) {
  const record = parseRecordVersion(form);
  if (!record.ok) return record;
  const parsed = parse(RetireGlAccountBodySchema, {
    expectedVersion: record.data.expectedVersion,
    effectiveTo: text(form, 'effectiveTo'),
  });
  return parsed.ok ? { ...parsed, id: record.data.id } : parsed;
}
export function parseRoles(form: FormData) {
  const roles = [...form.keys()]
    .filter((key) => key.startsWith('role.'))
    .flatMap((key) => {
      const roleKey = key.slice(5);
      const glAccountId = text(form, key);
      return glAccountId === text(form, 'current.' + roleKey)
        ? []
        : [{ roleKey, glAccountId, effectiveFrom: text(form, 'rolesFrom') }];
    });
  if (!roles.length)
    return { ok: false as const, errors: { rolesFrom: 'Choose at least one new account.' } };
  if (roles.some((role) => !role.glAccountId))
    return {
      ok: false as const,
      errors: { rolesFrom: 'Choose an account for each changed role.' },
    };
  const parsed = parse(SetGlAccountRolesBodySchema, { roles });
  return parsed.ok
    ? parsed
    : {
        ok: false as const,
        errors: { rolesFrom: Object.values(parsed.errors)[0] ?? 'Check the changed roles.' },
      };
}
export function parseLinks(form: FormData) {
  const links = [...form.keys()]
    .filter((key) => key.startsWith('link.'))
    .flatMap((key) => {
      const suffix = key.slice(5);
      const [ownerType, ownerId, purpose] = suffix.split('.');
      const value = text(form, key);
      return value === text(form, 'currentLink.' + suffix)
        ? []
        : [{ ownerType, ownerId, purpose, glAccountId: value || null }];
    });
  if (!links.length)
    return { ok: false as const, errors: { links: 'Choose at least one changed link.' } };
  return parse(SetGlAccountLinksBodySchema, { links });
}
