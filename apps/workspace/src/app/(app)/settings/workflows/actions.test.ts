import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import { IDLE } from '../action-state';

// The workflow Server Actions check the spec with the write contract before calling the API, so a threshold the
// contract refuses never reaches it. The guard and the API client are the only stand-ins.

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../guard', () => ({ requireSection: () => Promise.resolve({ accessToken: 't' }) }));
const api = vi.hoisted(() => ({
  addApprovalGroupMember: vi.fn(),
  addWorkflowVersion: vi.fn(),
  createApprovalGroup: vi.fn(),
  createDelegation: vi.fn(),
  createWorkflow: vi.fn(),
  deleteApprovalGroup: vi.fn(),
  publishWorkflowVersion: vi.fn(),
  removeApprovalGroupMember: vi.fn(),
  restoreWorkflowVersion: vi.fn(),
  revokeDelegation: vi.fn(),
}));
vi.mock('@/lib/api-admin', () => api);
const kernel = vi.hoisted(() => ({ previewRoute: vi.fn() }));
vi.mock('@/lib/api-kernel', () => kernel);

const {
  addMemberAction,
  createDelegationAction,
  createGroupAction,
  createWorkflowAction,
  restoreVersionAction,
  saveDraftAction,
  tryWorkflowAction,
} = await import('./actions');

const specWith = (value: string) =>
  JSON.stringify({
    documentType: 'test_memo',
    steps: [{ id: 'review', kind: 'role', role: 'finance', reason: 'Review' }],
    rules: [
      {
        id: 'big',
        when: { field: 'amountNpr', op: 'gt', value },
        add: { id: 'founder', kind: 'role', role: 'founder', reason: 'Founder approves' },
        reason: 'Large amounts',
      },
    ],
  });

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.addWorkflowVersion.mockResolvedValue({ version: 2 });
  api.createWorkflow.mockResolvedValue({ version: 1 });
});

describe('workflow amount threshold', () => {
  it('refuses a negative threshold on save and never calls the API', async () => {
    const state = await saveDraftAction(IDLE, form({ key: 'test_memo', spec: specWith('-5') }));
    expect(state).toMatchObject({ status: 'error' });
    expect(state.message).toContain('Enter an amount of zero or more.');
    expect(api.addWorkflowVersion).not.toHaveBeenCalled();
  });

  it('refuses a negative threshold on create and never calls the API', async () => {
    const state = await createWorkflowAction(
      IDLE,
      form({ key: 'test_memo', name: 'Test memo', spec: specWith('-0.01') }),
    );
    expect(state.message).toContain('Enter an amount of zero or more.');
    expect(api.createWorkflow).not.toHaveBeenCalled();
  });

  it('sends an unsigned threshold to the API as typed', async () => {
    const state = await saveDraftAction(IDLE, form({ key: 'test_memo', spec: specWith('100000') }));
    expect(state).toMatchObject({ status: 'ok' });
    expect(api.addWorkflowVersion).toHaveBeenCalledWith(
      expect.anything(),
      'test_memo',
      expect.objectContaining({
        rules: [
          expect.objectContaining({ when: { field: 'amountNpr', op: 'gt', value: '100000' } }),
        ],
      }),
    );
  });
});

describe('workflow save warnings', () => {
  const REVIEW_WARNING = {
    code: 'step_without_approver',
    stepId: 'review',
    message: 'No one can approve step "review" right now.',
  };

  it('a saved draft shows the warnings the API sent', async () => {
    api.addWorkflowVersion.mockResolvedValue({ version: 2, warnings: [REVIEW_WARNING] });
    const state = await saveDraftAction(IDLE, form({ key: 'test_memo', spec: specWith('100000') }));
    expect(state.status).toBe('ok');
    expect(state.message).toBe(
      'Saved as draft version 2. It is not in use until you publish it. Warning: No one can approve step "review" right now.',
    );
  });

  it('a new workflow shows the warnings the API sent', async () => {
    api.createWorkflow.mockResolvedValue({ version: 1, warnings: [REVIEW_WARNING] });
    const state = await createWorkflowAction(
      IDLE,
      form({ key: 'test_memo', name: 'Test memo', spec: specWith('100000') }),
    );
    expect(state.message).toBe(
      'Created "Test memo" as draft version 1. Publish it from the list below. Warning: No one can approve step "review" right now.',
    );
  });

  it('a save with no warnings keeps the message as it was', async () => {
    const state = await saveDraftAction(IDLE, form({ key: 'test_memo', spec: specWith('100000') }));
    expect(state.message).toBe('Saved as draft version 2. It is not in use until you publish it.');
  });

  it('a looped workflow is refused before the API is called', async () => {
    const when = { field: 'amountNpr', op: 'gt', value: '1' };
    const spec = JSON.stringify({
      documentType: 'test_memo',
      steps: [{ id: 'review', kind: 'role', role: 'finance', reason: 'Review' }],
      rules: [
        {
          id: 'r1',
          when,
          add: { id: 'a', kind: 'role', role: 'finance', reason: 'A' },
          position: { after: 'b' },
          reason: 'A',
        },
        {
          id: 'r2',
          when,
          add: { id: 'b', kind: 'role', role: 'finance', reason: 'B' },
          position: { after: 'a' },
          reason: 'B',
        },
      ],
    });
    const state = await saveDraftAction(IDLE, form({ key: 'test_memo', spec }));
    expect(state.status).toBe('error');
    expect(state.message).toContain('steps are placed after each other in a loop');
    expect(api.addWorkflowVersion).not.toHaveBeenCalled();
  });
});

describe('delegations and group members (X-W04)', () => {
  it('W1 a delegation needs a reason and sends it trimmed', async () => {
    const valid = {
      fromUserId: 'a',
      toUserId: 'b',
      startsAt: '2026-11-10T09:00',
      endsAt: '2026-11-11T09:00',
    };
    const blank = await createDelegationAction(IDLE, form({ ...valid, reason: '   ' }));
    expect(blank).toMatchObject({
      status: 'error',
      message: 'Enter why the person is standing in.',
    });
    expect(api.createDelegation).not.toHaveBeenCalled();

    await createDelegationAction(IDLE, form({ ...valid, reason: '  Annual leave ' }));
    expect(api.createDelegation).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ reason: 'Annual leave' }),
    );
  });

  it('W2 a member window is sent with the Nepal offset and checked', async () => {
    await addMemberAction(
      IDLE,
      form({ groupId: 'g', userId: 'u', validFrom: '2026-11-10T09:00', validTo: '' }),
    );
    expect(api.addApprovalGroupMember).toHaveBeenLastCalledWith(expect.anything(), 'g', 'u', {
      validFrom: '2026-11-10T09:00:00+05:45',
      validTo: null,
    });

    api.addApprovalGroupMember.mockClear();
    await addMemberAction(IDLE, form({ groupId: 'g', userId: 'u' }));
    expect(api.addApprovalGroupMember).toHaveBeenCalledTimes(1);
    expect(api.addApprovalGroupMember.mock.calls[0]).toHaveLength(3);

    api.addApprovalGroupMember.mockClear();
    const backwards = await addMemberAction(
      IDLE,
      form({
        groupId: 'g',
        userId: 'u',
        validFrom: '2026-11-11T09:00',
        validTo: '2026-11-10T09:00',
      }),
    );
    expect(backwards.message).toBe('The membership must end after it starts.');
    expect(api.addApprovalGroupMember).not.toHaveBeenCalled();
  });
});

describe('restore and Try it (X-W03)', () => {
  it('AR1 restoreVersionAction restores and says a second person publishes', async () => {
    api.restoreWorkflowVersion.mockResolvedValue({ version: 4, warnings: [] });
    const state = await restoreVersionAction(IDLE, form({ key: 'match_exception', version: '1' }));
    expect(api.restoreWorkflowVersion).toHaveBeenCalledWith(
      { accessToken: 't' },
      'match_exception',
      1,
    );
    expect(state).toEqual({
      status: 'ok',
      message:
        'Restored version 1 as draft version 4. It is not in use until someone other than you publishes it.',
    });
  });

  it('AR2 restoreVersionAction passes the API refusal on in plain words', async () => {
    const message = 'Version 1 is a draft. Only a published or retired version can be restored.';
    api.restoreWorkflowVersion.mockRejectedValue(
      new ApiError(409, 'conflict', { error: { code: 'conflict', message, correlationId: 'c1' } }),
    );
    const state = await restoreVersionAction(IDLE, form({ key: 'match_exception', version: '1' }));
    expect(state).toEqual({ status: 'error', message });
  });

  it('AT1 tryWorkflowAction previews the version and the version in use without a requester', async () => {
    const plan = {
      steps: [
        {
          seq: 1,
          kind: 'role',
          roleKey: 'finance',
          reason: 'Finance signs',
          eligibleUserIds: ['u1'],
          blocked: false,
        },
      ],
      blocked: false,
      warnings: [],
    };
    kernel.previewRoute.mockResolvedValue(plan);
    const input = {
      documentType: 'match_exception',
      version: 3,
      publishedVersion: 2,
      facts: { amountNpr: '5000' },
    };
    const result = await tryWorkflowAction(input);
    expect(kernel.previewRoute).toHaveBeenCalledTimes(2);
    const sent = { documentType: 'match_exception', facts: { amountNpr: '5000' }, sodUserIds: [] };
    expect(kernel.previewRoute).toHaveBeenNthCalledWith(
      1,
      { accessToken: 't' },
      { ...sent, version: 3 },
    );
    expect(kernel.previewRoute).toHaveBeenNthCalledWith(
      2,
      { accessToken: 't' },
      { ...sent, version: 2 },
    );
    expect(result).toEqual({
      ok: true,
      runs: [
        { version: 3, inUse: false, plan },
        { version: 2, inUse: true, plan },
      ],
    });

    const same = await tryWorkflowAction({ ...input, publishedVersion: 3 });
    expect(kernel.previewRoute).toHaveBeenCalledTimes(3);
    expect(same).toEqual({ ok: true, runs: [{ version: 3, inUse: true, plan }] });
  });

  it('AT2 tryWorkflowAction refuses a malformed request without calling the API', async () => {
    const result = await tryWorkflowAction({
      documentType: '',
      version: 0,
      publishedVersion: null,
      facts: {},
    } as never);
    expect(result).toEqual({ ok: false, message: 'Check the values and try again.' });
    expect(kernel.previewRoute).not.toHaveBeenCalled();
  });
});

describe('field errors (X-W03)', () => {
  it('FE1 createGroupAction puts each problem on its field', async () => {
    const state = await createGroupAction(IDLE, form({ key: 'Bad Key', name: ' ' }));
    expect(state.status).toBe('error');
    expect(state.fieldErrors).toEqual({
      key: 'Use lowercase letters, digits, _ . - (start with a letter, max 64).',
      name: 'Enter a name.',
    });
    expect(state.fields).toEqual({ key: 'Bad Key', name: ' ' });
    expect(api.createApprovalGroup).not.toHaveBeenCalled();
  });

  it('FE2 addMemberAction puts "Choose a person to add." on the person field', async () => {
    const state = await addMemberAction(IDLE, form({ groupId: 'g1', userId: '' }));
    expect(state).toEqual({
      status: 'error',
      message: 'Choose a person to add.',
      fieldErrors: { userId: 'Choose a person to add.' },
    });
  });

  it('FE3 createWorkflowAction puts a bad key or empty name on its field', async () => {
    const state = await createWorkflowAction(
      IDLE,
      form({ key: '9x', name: '', spec: specWith('100') }),
    );
    expect(state.fieldErrors).toEqual({
      key: 'Use lowercase letters, digits, _ . - (start with a letter, max 64).',
      name: 'Enter a name.',
    });
    expect(api.createWorkflow).not.toHaveBeenCalled();
  });
});
