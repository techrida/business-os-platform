import { beforeEach, expect, it, vi } from 'vitest';

import {
  getGlBooks,
  getPostingRun,
  exportPostingRun,
  ignorePostingException,
  listPostingExceptions,
  openBooks,
} from './api-gl-books';
import { apiFetch } from './api';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['accountant'] } as Session;
const books = {
  state: 'setup',
  currentGeneration: 0,
  booksStartDate: null,
  trialStartedAt: null,
  trialStartedBy: null,
  openedAt: null,
  openedBy: null,
  lateDatePolicy: 'first_open_period',
  roundingToleranceNpr: '0.05',
  stockValuationStartDate: null,
  version: 1,
  createdAt: null,
  updatedAt: '2026-12-01T00:00:00Z',
  unpostedEvents: 0,
  openExceptions: 0,
  runningRunId: null,
  missingRoles: [],
  exampleRows: 0,
  activeRuleSetId: null,
};
const postingRun = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'rebuild',
  generation: 2,
  status: 'clean',
  startedBy: '00000000-0000-4000-8000-000000000002',
  startedAt: '2026-12-01T00:00:00Z',
  finishedAt: '2026-12-01T00:01:00Z',
  cutoffCreatedAt: null,
  lastEventId: null,
  eventCount: 0,
  journalCount: 0,
  exceptionCount: 0,
  error: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:01:00Z',
};
const run = {
  ...postingRun,
  report: { tieOuts: [] },
};

beforeEach(() => vi.clearAllMocks());

it('reads and validates the books DTO', async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json(books));
  await expect(getGlBooks(session)).resolves.toEqual(books);
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/gl/books', undefined);
});

it('encodes run IDs and reads run detail without an export query', async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json(run));
  await getPostingRun(session, 'a/b');
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/gl/posting-runs/a%2Fb', undefined);
});

it('posts to the audited run export route', async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json(run));
  await exportPostingRun(session, 'a/b');
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/gl/posting-runs/a%2Fb/export', {
    method: 'POST',
  });
});

it('encodes exception filters and reads the total count', async () => {
  const response = Response.json([]);
  response.headers.set('x-total-count', '7');
  vi.mocked(apiFetch).mockResolvedValue(response);
  await expect(
    listPostingExceptions(session, { status: 'open', limit: 25, offset: 0 }),
  ).resolves.toEqual({ items: [], total: 7 });
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/gl/exceptions?status=open&limit=25&offset=0');
});

it('sends the fresh ID token only on open', async () => {
  vi.mocked(apiFetch).mockResolvedValue(Response.json(postingRun));
  await openBooks(
    session,
    { expectedVersion: 1, confirmText: 'OPEN THE BOOKS' },
    'key-1',
    'fresh-token',
  );
  expect(apiFetch).toHaveBeenCalledWith(session, '/v1/gl/books/open', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': 'key-1',
      'x-bos-id-token': 'fresh-token',
    },
    body: '{"expectedVersion":1,"confirmText":"OPEN THE BOOKS"}',
  });
});

it('sends an ignore command with an idempotency key', async () => {
  const exception = {
    id: '00000000-0000-4000-8000-000000000003',
    postingEventId: '00000000-0000-4000-8000-000000000004',
    generation: 2,
    code: 'NO_RULE',
    detail: {},
    status: 'ignored_with_reason',
    attempts: 1,
    resolvedBy: null,
    resolvedAt: null,
    reason: 'Reviewed',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    eventType: 'bill.approved',
    sourceType: 'bill',
    sourceId: '00000000-0000-4000-8000-000000000005',
    sourceNumber: null,
    accountingDate: '2026-12-01',
    reasonText: 'No posting rule for bill.approved.',
  };
  vi.mocked(apiFetch).mockResolvedValue(Response.json(exception));
  await ignorePostingException(
    session,
    exception.id,
    { expectedVersion: 1, reason: 'Reviewed' },
    'key-2',
  );
  expect(apiFetch).toHaveBeenCalledWith(session, `/v1/gl/exceptions/${exception.id}/ignore`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'key-2' },
    body: '{"expectedVersion":1,"reason":"Reviewed"}',
  });
});
