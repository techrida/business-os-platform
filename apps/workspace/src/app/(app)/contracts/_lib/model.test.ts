import { CONTRACT_STATUSES, CONTRACT_VERSION_STATUSES } from '@bos/contracts';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { ApiError } = await import('@/lib/api');
const {
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TONES,
  VERSION_STATUS_LABELS,
  VERSION_STATUS_TONES,
  clausesFromForm,
  contractFailure,
} = await import('./model');

const body = (error: Record<string, unknown>) => ({
  error: { message: 'm', correlationId: 'abcdefgh', ...error },
});

it('W3 labels cover every status and failures have plain words', () => {
  for (const s of CONTRACT_STATUSES) {
    expect(CONTRACT_STATUS_LABELS[s]).toBeTruthy();
    expect(CONTRACT_STATUS_TONES[s]).toBeTruthy();
  }
  for (const s of CONTRACT_VERSION_STATUSES) {
    expect(VERSION_STATUS_LABELS[s]).toBeTruthy();
    expect(VERSION_STATUS_TONES[s]).toBeTruthy();
  }
  expect(VERSION_STATUS_LABELS.pending_approval).toBe('Waiting for approval');
  expect(VERSION_STATUS_LABELS.approved).toBe('Approved');

  expect(
    contractFailure(new ApiError(409, '', body({ code: 'contract_version_live' })), 'revise')
      .message,
  ).toBe('A version of this contract is already in progress.');
  expect(
    contractFailure(
      new ApiError(403, '', body({ code: 'forbidden', reason: 'separation_of_duties' })),
      'submit',
    ).message,
  ).toBe('You cannot do this because you worked on this contract.');
  expect(
    contractFailure(new ApiError(422, '', body({ code: 'NO_ELIGIBLE_APPROVER' })), 'submit')
      .message,
  ).toBe(
    'Nobody can approve this contract right now. Nothing was submitted. Ask an administrator to check the Contract approval route.',
  );
  expect(contractFailure(new ApiError(409, '', body({ code: 'conflict' })), 'save')).toEqual({
    message: 'This page is out of date. Reload it and try again.',
    reload: true,
  });
  expect(
    contractFailure(new ApiError(409, '', body({ code: 'quotation_not_accepted' })), 'create'),
  ).toEqual({
    message: 'Only an accepted quotation can become a contract.',
    field: 'quotationVersionId',
  });
  expect(contractFailure(new Error('network'), 'terminate').message).toBe(
    'The contract could not be terminated right now. Try again.',
  );

  const form = new FormData();
  form.set('clauses.0.key', 'parties');
  form.set('clauses.0.title', 'Parties');
  form.set('clauses.0.body', 'A and B');
  form.set('clauses.1.key', 'price');
  form.set('clauses.1.title', 'Price');
  form.set('clauses.1.body', '10');
  form.set('clauses.3.key', 'skipped');
  expect(clausesFromForm(form)).toEqual([
    { key: 'parties', title: 'Parties', body: 'A and B' },
    { key: 'price', title: 'Price', body: '10' },
  ]);
});
