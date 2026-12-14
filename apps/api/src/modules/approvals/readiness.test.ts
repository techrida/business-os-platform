import {
  WorkflowSpecSchema,
  type RoleKey,
  type StepSpec,
  type WorkflowRule,
  type WorkflowSpec,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { buildDirectory, type DirectoryData } from './router';
import { READINESS_REASONS, readinessOf } from './readiness';

const F = 'f0000000-0000-4000-8000-000000000001';
const A = 'f0000000-0000-4000-8000-000000000002';
const B = 'f0000000-0000-4000-8000-000000000003';
const NOW = new Date('2026-12-01T06:00:00Z');

function dir(roleMembers: Record<string, string[]>, extra: Partial<DirectoryData> = {}) {
  return buildDirectory(
    {
      roleMembers: new Map(Object.entries(roleMembers)),
      groups: new Map(),
      delegations: [],
      ...extra,
    },
    { now: NOW, documentType: 'test_doc' },
  );
}

function spec(
  steps: StepSpec[],
  rules: WorkflowRule[] = [],
  distinctApprovers = false,
): WorkflowSpec {
  return WorkflowSpecSchema.parse({
    documentType: 'test_doc',
    steps,
    rules,
    distinctApprovers,
  });
}

function role(id: string, roleKey: RoleKey): StepSpec {
  return { id, kind: 'role', role: roleKey, reason: 'r' };
}

describe('readinessOf', () => {
  it('two-person company: each step has one approver', () => {
    expect(
      readinessOf(
        spec([role('fin', 'finance'), role('fdr', 'founder')], [], true),
        dir({ founder: [F], finance: [A] }),
      ),
    ).toEqual([
      { documentType: 'test_doc', stepId: 'fin', reason: READINESS_REASONS.oneApprover },
      { documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.oneApprover },
    ]);
  });

  it('one person holds two roles under distinct approvers', () => {
    expect(
      readinessOf(
        spec([role('mgmt', 'management'), role('fdr', 'founder')], [], true),
        dir({ founder: [F], management: [F] }),
      ),
    ).toEqual([
      { documentType: 'test_doc', stepId: 'mgmt', reason: READINESS_REASONS.oneApprover },
      { documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.notDistinct },
    ]);
  });

  it('a role nobody holds', () => {
    expect(
      readinessOf(
        spec([role('fin', 'finance'), role('mgmt', 'management')]),
        dir({ finance: [A, B] }),
      ),
    ).toEqual([{ documentType: 'test_doc', stepId: 'mgmt', reason: READINESS_REASONS.noApprover }]);
  });

  it('an active delegate covers an approver who is away', () => {
    const workflow = spec([role('fin', 'finance'), role('fdr', 'founder')]);
    const delegation = {
      fromUserId: A,
      toUserId: B,
      startsAt: new Date('2026-11-30T00:00:00Z'),
      endsAt: new Date('2026-12-10T00:00:00Z'),
      documentType: null,
      revokedAt: null,
    };

    expect(
      readinessOf(workflow, dir({ founder: [F], finance: [A] }, { delegations: [delegation] })),
    ).toEqual([{ documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.oneApprover }]);
    expect(
      readinessOf(
        workflow,
        dir(
          { founder: [F], finance: [A] },
          { delegations: [{ ...delegation, endsAt: new Date('2026-11-30T12:00:00Z') }] },
        ),
      ),
    ).toEqual([
      { documentType: 'test_doc', stepId: 'fin', reason: READINESS_REASONS.oneApprover },
      { documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.oneApprover },
    ]);
  });

  it('a rule step is judged with the base steps, once', () => {
    const when = { field: 'flag', op: 'eq', value: false } as const;
    const workflow = spec(
      [role('fin', 'finance')],
      [
        {
          id: 'r1',
          when,
          add: role('fdr', 'founder'),
          position: 'end',
          reason: 'Founder approval',
        },
        {
          id: 'r2',
          when,
          add: role('fdr2', 'founder'),
          position: 'end',
          reason: 'Second founder approval',
        },
      ],
    );

    expect(readinessOf(workflow, dir({ finance: [A, B] }))).toEqual([
      { documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.noApprover },
      { documentType: 'test_doc', stepId: 'fdr2', reason: READINESS_REASONS.noApprover },
    ]);
  });

  it('department-head and named-person steps fall back, and nobody holds the fallback', () => {
    const workflow = spec([
      { id: 'head', kind: 'department_head', fallbackRoles: ['management'], reason: 'r' },
      {
        id: 'named',
        kind: 'fact_user',
        fact: 'ownerUserId',
        fallbackRoles: ['management'],
        reason: 'r',
      },
    ]);

    expect(readinessOf(workflow, dir({ finance: [A, B] }))).toEqual([
      { documentType: 'test_doc', stepId: 'head', reason: READINESS_REASONS.noFallback },
      { documentType: 'test_doc', stepId: 'named', reason: READINESS_REASONS.noFallback },
    ]);
    expect(readinessOf(workflow, dir({ finance: [A, B], management: [A, B] }))).toEqual([]);
  });

  it('a group that does not exist', () => {
    expect(
      readinessOf(spec([{ id: 'grp', kind: 'group', group: 'missing', reason: 'r' }]), dir({})),
    ).toEqual([{ documentType: 'test_doc', stepId: 'grp', reason: READINESS_REASONS.noApprover }]);
  });

  it('three distinct people each receive the single-approver notice', () => {
    expect(
      readinessOf(
        spec(
          [role('fin', 'finance'), role('mgmt', 'management'), role('fdr', 'founder')],
          [],
          true,
        ),
        dir({ finance: [A], management: [B], founder: [F] }),
      ),
    ).toEqual([
      { documentType: 'test_doc', stepId: 'fin', reason: READINESS_REASONS.oneApprover },
      { documentType: 'test_doc', stepId: 'mgmt', reason: READINESS_REASONS.oneApprover },
      { documentType: 'test_doc', stepId: 'fdr', reason: READINESS_REASONS.oneApprover },
    ]);
  });

  it('the sentences are fixed', () => {
    expect(READINESS_REASONS).toStrictEqual({
      noApprover: 'No one can approve this step today.',
      noFallback:
        'No one in its fallback roles can approve this step today, so a request that names no approver stops here.',
      notDistinct:
        'This step needs a person who did not approve an earlier step, and nobody is left today.',
      oneApprover:
        'Only one person can approve this step today, so a request they raise themselves stops here.',
    });
  });
});
