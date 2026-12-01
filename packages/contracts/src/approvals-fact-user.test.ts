// The fact_user step kind and ordered fallbackRoles (D-P5-11): what a spec may say, and that a spec without them
// parses exactly as before.
import { describe, expect, it } from 'vitest';

import { StepSpecSchema } from './approvals.js';

const pm = {
  id: 'project_manager',
  kind: 'fact_user',
  fact: 'projectManagerUserId',
  fallbackRoles: ['operations_head', 'management'],
  reason: 'Project Manager approval',
};
const head = { id: 'line_manager', kind: 'department_head', reason: 'Line manager approval' };

const issues = (input: unknown): string[] => {
  const parsed = StepSpecSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('StepSpecSchema: fact_user and fallbackRoles', () => {
  it('accepts a fact_user step with its fact and fallback roles, unchanged', () => {
    expect(StepSpecSchema.parse(pm)).toEqual(pm);
  });

  it('keeps fallbackRoles on a department_head step and does not default fallbackRole beside it', () => {
    const parsed = StepSpecSchema.parse({
      ...head,
      fallbackRoles: ['operations_head', 'management'],
    });
    expect(parsed).toEqual({ ...head, fallbackRoles: ['operations_head', 'management'] });
    expect('fallbackRole' in parsed).toBe(false);
  });

  it('still defaults fallbackRole on a department_head step without fallbackRoles', () => {
    expect(StepSpecSchema.parse(head)).toEqual({ ...head, fallbackRole: 'operations_head' });
  });

  it.each<[string, unknown, string]>([
    [
      'a fact_user step without its fact',
      { ...pm, fact: undefined },
      'fact: fact is required on fact_user steps and applies to them only',
    ],
    [
      'a fact on another kind',
      { ...head, fact: 'projectManagerUserId' },
      'fact: fact is required on fact_user steps and applies to them only',
    ],
    [
      'a fact_user step without fallbackRoles',
      { ...pm, fallbackRoles: undefined },
      'fallbackRoles: fallbackRoles is required on fact_user steps and applies to department_head steps too',
    ],
    [
      'fallbackRoles on a role step',
      { id: 'r', kind: 'role', role: 'finance', fallbackRoles: ['management'], reason: 'r' },
      'fallbackRoles: fallbackRoles is required on fact_user steps and applies to department_head steps too',
    ],
    [
      'fallbackRole beside fallbackRoles',
      { ...head, fallbackRole: 'founder', fallbackRoles: ['management'] },
      'fallbackRoles: give fallbackRole or fallbackRoles, not both',
    ],
    [
      'fallbackRole on a fact_user step',
      { ...pm, fallbackRole: 'founder' },
      'fallbackRole: fallbackRole applies to department_head steps only',
    ],
    [
      'a repeated fallback role',
      { ...pm, fallbackRoles: ['management', 'management'] },
      'fallbackRoles: fallbackRoles must not repeat a role',
    ],
    [
      'no fallback roles',
      { ...pm, fallbackRoles: [] },
      'fallbackRoles: Too small: expected array to have >=1 items',
    ],
    [
      'an empty fact',
      { ...pm, fact: '' },
      'fact: Too small: expected string to have >=1 characters',
    ],
  ])('refuses %s', (_label, input, message) => {
    expect(issues(input)).toContain(message);
  });

  it('refuses more than four fallback roles', () => {
    const five = ['operations_head', 'management', 'founder', 'finance', 'accountant'];
    expect(issues({ ...pm, fallbackRoles: five })).toHaveLength(1);
  });
});
