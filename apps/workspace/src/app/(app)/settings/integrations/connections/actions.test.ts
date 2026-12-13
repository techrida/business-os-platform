import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  listAdapters: vi.fn(),
  listConnections: vi.fn(),
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  testConnection: vi.fn(),
  listConnectionCalls: vi.fn(),
  retryCall: vi.fn(),
}));
vi.mock('@/lib/api-integrations', () => api);

const { addConnectionAction, disableConnectionAction, retryCallAction, testConnectionAction } =
  await import('./actions');

const CID = '11111111-1111-4111-8111-111111111111';
const LID = '33333333-3333-4333-8333-333333333333';
const KEY = '22222222-2222-4222-8222-222222222222';
const PATH = '/settings/integrations/connections';

const conn = (over: Partial<IntegrationConnectionDto> = {}): IntegrationConnectionDto => ({
  id: CID,
  adapterKey: 'echo',
  name: 'Echo test',
  config: {},
  hasCredentials: false,
  status: 'active',
  consecutiveFailures: 0,
  lastOkAt: '2026-12-04T06:00:00.000Z',
  lastError: null,
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-04T06:00:00.000Z',
  ...over,
});

const callRow = (over: Partial<IntegrationCallDto> = {}): IntegrationCallDto => ({
  id: LID,
  connectionId: CID,
  direction: 'out',
  operation: 'echo',
  status: 'dead',
  attempts: 5,
  maxAttempts: 5,
  nextAttemptAt: null,
  requestSummary: null,
  responseSummary: null,
  externalRef: null,
  error: 'Provider answered 503',
  createdAt: '2026-12-04T06:00:00.000Z',
  finishedAt: '2026-12-04T06:40:00.000Z',
  ...over,
});

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.append(key, value);
  return data;
};

const validForm = () =>
  form({
    adapterKey: 'echo',
    name: 'Echo test',
    config: '{}',
    idempotencyKey: KEY,
  });

const IDLE = { status: 'idle' as const, message: '' };

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('add connection action', () => {
  it('adds a connection with the parsed settings and credentials and the form key', async () => {
    api.createConnection.mockResolvedValue(conn({ status: 'draft' }));

    const state = await addConnectionAction(
      IDLE,
      form({
        adapterKey: 'echo',
        name: ' Echo test ',
        config: '{"region":"np"}',
        credentials: '{"secret":"s"}',
        idempotencyKey: KEY,
      }),
    );

    expect(guard.requireSection).toHaveBeenCalledWith('connections');
    expect(api.createConnection).toHaveBeenCalledExactlyOnceWith(
      session,
      {
        adapterKey: 'echo',
        name: 'Echo test',
        config: { region: 'np' },
        credentials: { secret: 's' },
      },
      KEY,
    );
    expect(state).toEqual({
      status: 'ok',
      message: 'Added Echo test. Press Test connection to switch it on.',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
  });

  it('sends no credentials when the box is empty and {} when settings are empty', async () => {
    api.createConnection.mockResolvedValue(conn({ status: 'draft' }));

    await addConnectionAction(
      IDLE,
      form({
        adapterKey: 'echo',
        name: 'Echo test',
        config: '',
        credentials: '',
        idempotencyKey: KEY,
      }),
    );

    expect(api.createConnection).toHaveBeenCalledExactlyOnceWith(
      session,
      { adapterKey: 'echo', name: 'Echo test', config: {} },
      KEY,
    );
  });

  it('puts each problem under its field, never returns credentials, and calls nothing', async () => {
    const state = await addConnectionAction(
      IDLE,
      form({
        adapterKey: 'Bad Key',
        name: '',
        config: '[1]',
        credentials: '{oops',
        idempotencyKey: KEY,
      }),
    );

    expect(state.status).toBe('error');
    expect(state.message).toBe('Check the highlighted fields.');
    expect(state.fieldErrors).toEqual({
      adapterKey: 'Choose a service.',
      name: 'Enter a name.',
      config: 'Enter the settings as a JSON object, for example {}.',
      credentials: 'Enter the credentials as a JSON object. Type them again.',
    });
    expect(state.fields).toEqual({ adapterKey: 'Bad Key', name: '', config: '[1]' });
    expect(JSON.stringify(state)).not.toContain('oops');
    expect(api.createConnection).not.toHaveBeenCalled();
  });

  it("puts the API's refusals under the right field", async () => {
    api.createConnection
      .mockRejectedValueOnce(
        new ApiError(422, 'x', {
          error: {
            code: 'unprocessable',
            message: 'The credentials do not fit this adapter.',
            correlationId: 'c',
            fieldErrors: { credentials: 'The credentials do not fit this adapter.' },
          },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError(422, 'x', {
          error: {
            code: 'unprocessable',
            message: 'The settings do not fit this adapter.',
            correlationId: 'c',
            fieldErrors: { config: 'The settings do not fit this adapter.' },
          },
        }),
      )
      .mockRejectedValueOnce(
        new ApiError(409, 'x', {
          error: {
            code: 'conflict',
            message: 'A connection with this name already exists for this adapter.',
            correlationId: 'c',
          },
        }),
      );

    const credentialsState = await addConnectionAction(
      IDLE,
      form({
        adapterKey: 'echo',
        name: 'Echo test',
        config: '{}',
        credentials: '{"secret":"s"}',
        idempotencyKey: KEY,
      }),
    );
    expect(credentialsState.fieldErrors).toEqual({
      credentials: 'The credentials do not fit this adapter.',
    });

    const configState = await addConnectionAction(IDLE, validForm());
    expect(configState.fieldErrors).toEqual({ config: 'The settings do not fit this adapter.' });

    const nameState = await addConnectionAction(IDLE, validForm());
    expect(nameState.fieldErrors).toEqual({
      name: 'A connection with this name already exists for this adapter.',
    });
    expect(JSON.stringify(nameState)).not.toContain('secret');
  });
});

describe('test connection action', () => {
  it('reports a passing and a failing test', async () => {
    api.testConnection
      .mockResolvedValueOnce({ ok: true, error: null, status: 'active' })
      .mockResolvedValueOnce({ ok: false, error: 'Provider answered 401', status: 'error' });

    const passing = await testConnectionAction(CID);
    expect(api.testConnection).toHaveBeenCalledWith(session, CID);
    expect(passing).toEqual({ status: 'ok', message: 'The connection works. It is active.' });

    const failing = await testConnectionAction(CID);
    expect(failing).toEqual({
      status: 'error',
      message: 'The test failed: Provider answered 401',
    });

    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
    expect(cache.revalidatePath).toHaveBeenCalledWith(`${PATH}/${CID}`);
  });
});

describe('disable connection action', () => {
  it('disables with the version and the given key', async () => {
    api.updateConnection.mockResolvedValue(conn({ status: 'disabled' }));

    const state = await disableConnectionAction(CID, 2, KEY);

    expect(api.updateConnection).toHaveBeenCalledExactlyOnceWith(
      session,
      CID,
      { version: 2, status: 'disabled' },
      KEY,
    );
    expect(state).toEqual({ status: 'ok', message: 'Disabled Echo test.' });
    expect(cache.revalidatePath).toHaveBeenCalledWith(PATH);
  });

  it('refuses a malformed id or version without calling the API, and says so on a 403', async () => {
    const badId = await testConnectionAction('nope');
    const badVersion = await disableConnectionAction(CID, 0);
    const badCall = await retryCallAction(CID, 'nope');

    expect(badId.message).toBe('That connection could not be found. Reload the page.');
    expect(badVersion.message).toBe('That connection could not be found. Reload the page.');
    expect(badCall.message).toBe('That call could not be found. Reload the page.');
    expect(api.testConnection).not.toHaveBeenCalled();
    expect(api.updateConnection).not.toHaveBeenCalled();
    expect(api.retryCall).not.toHaveBeenCalled();

    api.updateConnection.mockRejectedValue(new ApiError(403, 'x', {}));
    const forbidden = await disableConnectionAction(CID, 2);
    expect(forbidden.message).toBe("You don't have permission to disable connections.");
  });
});

describe('retry call action', () => {
  it('retries a failed call and passes the not-dead refusal', async () => {
    api.retryCall.mockResolvedValueOnce(callRow({ status: 'queued' })).mockRejectedValueOnce(
      new ApiError(409, 'x', {
        error: {
          code: 'integration_call_not_dead',
          message: 'Only a call that has stopped retrying can be retried.',
          correlationId: 'c',
        },
      }),
    );

    const queued = await retryCallAction(CID, LID, KEY);
    expect(api.retryCall).toHaveBeenCalledWith(session, LID, KEY);
    expect(queued).toEqual({
      status: 'ok',
      message: 'Queued again. It runs within a few seconds.',
    });
    expect(cache.revalidatePath).toHaveBeenCalledWith(`${PATH}/${CID}`);

    const notDead = await retryCallAction(CID, LID, KEY);
    expect(notDead).toEqual({
      status: 'error',
      message: 'Only a call that has stopped retrying can be retried.',
    });
  });
});
