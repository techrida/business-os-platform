import {
  ChangeEmployeeSalaryBodySchema,
  DecimalString,
  SaveSalaryStructureBodySchema,
  type ChangeEmployeeSalaryBody,
  type SalaryStructureComponentInput,
  type SaveSalaryStructureBody,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { z } from 'zod';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export function parseStructure(
  form: FormData,
):
  | { ok: true; id: string | null; data: SaveSalaryStructureBody }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const name = text(form, 'name').trim();
  if (name === '' || name.length > 120) {
    errors.name = 'Enter a name of up to 120 characters.';
  }
  const rawId = text(form, 'id').trim();
  const id = rawId === '' ? null : rawId;

  const indices = new Set<number>();
  for (const key of form.keys()) {
    const match = /^component:(\d+):(componentId|defaultAmount)$/.exec(key);
    if (match !== null) indices.add(Number(match[1]));
  }
  const components: SalaryStructureComponentInput[] = [];
  for (const index of [...indices].sort((a, b) => a - b)) {
    const componentId = text(form, `component:${index}:componentId`).trim();
    if (componentId === '') continue;
    const defaultRaw = text(form, `component:${index}:defaultAmount`).trim();
    if (defaultRaw !== '') {
      if (!DecimalString.safeParse(defaultRaw).success || new Dec(defaultRaw).isNegative()) {
        errors[`component:${index}:defaultAmount`] = 'Enter an amount of zero or more.';
        continue;
      }
      components.push({ componentId, defaultAmount: defaultRaw });
    } else {
      components.push({ componentId });
    }
  }

  const statusRaw = text(form, 'status').trim();
  const expectedRaw = text(form, 'expectedVersion').trim();
  let expectedVersion: number | undefined;
  if (expectedRaw !== '') {
    const parsedVersion = Number(expectedRaw);
    if (Number.isInteger(parsedVersion) && parsedVersion >= 1) {
      expectedVersion = parsedVersion;
    } else {
      errors.expectedVersion = 'Reload the page and try again.';
    }
  }
  const body = {
    ...(expectedVersion === undefined ? {} : { expectedVersion }),
    name,
    components,
    ...(statusRaw === '' ? {} : { status: statusRaw }),
  };
  const parsed = SaveSalaryStructureBodySchema.safeParse(body);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      if (path[0] === 'name') {
        if (!errors.name) errors.name = 'Enter a name of up to 120 characters.';
      } else if (path[0] === 'components' && path[2] === 'defaultAmount') {
        const key = `component:${path[1]}:defaultAmount`;
        if (!errors[key]) errors[key] = 'Enter an amount of zero or more.';
      } else {
        const key = path.join('.') === '' ? 'form' : path.join('.');
        if (!errors[key]) errors[key] = issue.message;
      }
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) return { ok: false, errors };
  return { ok: true, id, data: parsed.data };
}

export function parseSalaryChange(
  form: FormData,
):
  | { ok: true; employeeId: string; data: ChangeEmployeeSalaryBody }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const employeeId = text(form, 'employeeId').trim();
  if (!z.guid().safeParse(employeeId).success) {
    errors.employeeId = 'This form is incomplete. Reload the page and try again.';
  }
  const effectiveFrom = text(form, 'effectiveFrom').trim();
  if (!z.iso.date().safeParse(effectiveFrom).success) {
    errors.effectiveFrom = 'Choose the first day.';
  }
  const structureId = text(form, 'structureId').trim();
  if (!z.guid().safeParse(structureId).success) {
    errors.structureId = 'Choose a salary structure.';
  }
  const reason = text(form, 'reason').trim();
  if (reason === '' || reason.length > 500) {
    errors.reason = 'Say why, in up to 500 characters.';
  }

  const indices = new Set<number>();
  for (const key of form.keys()) {
    const match = /^amount:(\d+):amount$/.exec(key);
    if (match !== null) indices.add(Number(match[1]));
  }
  const amounts: { componentId: string; amount: string }[] = [];
  let invalidAmount = false;
  for (const index of [...indices].sort((a, b) => a - b)) {
    const raw = text(form, `amount:${index}:amount`).trim();
    if (raw === '') continue;
    const componentId = text(form, `amount:${index}:componentId`).trim();
    if (
      !DecimalString.safeParse(raw).success ||
      new Dec(raw).isNegative() ||
      !z.guid().safeParse(componentId).success
    ) {
      errors[`amount:${index}:amount`] = 'Enter an amount of zero or more.';
      invalidAmount = true;
      continue;
    }
    amounts.push({ componentId, amount: raw });
  }
  if (amounts.length === 0 && !invalidAmount) {
    errors.amounts = 'Enter at least one amount.';
  }

  const parsed = ChangeEmployeeSalaryBodySchema.safeParse({
    effectiveFrom,
    structureId,
    amounts,
    reason,
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      if (path[0] === 'effectiveFrom') {
        if (!errors.effectiveFrom) errors.effectiveFrom = 'Choose the first day.';
      } else if (path[0] === 'structureId') {
        if (!errors.structureId) errors.structureId = 'Choose a salary structure.';
      } else if (path[0] === 'reason') {
        if (!errors.reason) errors.reason = 'Say why, in up to 500 characters.';
      } else if (path[0] === 'amounts') {
        if (!errors.amounts && !invalidAmount) errors.amounts = 'Enter at least one amount.';
      } else {
        const key = path.join('.') === '' ? 'form' : path.join('.');
        if (!errors[key]) errors[key] = issue.message;
      }
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) return { ok: false, errors };
  return { ok: true, employeeId, data: parsed.data };
}
