import { ErrorBodySchema, InvoiceHoldDtoSchema } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ID, KEY } from '../_lib/test-fixtures';

import { openHoldAction, resolveHoldAction, type HoldActionState } from './hold-actions';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({ requireStaffSession: vi.fn(), apiFetch: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: mocks.apiFetch,
}));

const prev: HoldActionState = { key: KEY };
const HOLD = '99999999-9999-4999-8999-999999999999';

function form(entries: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.append(k, v);
  return f;
}

const opening = (over: Record<string, string> = {}) => ({
  invoiceId: ID,
  idempotencyKey: KEY,
  kind: 'dispute',
  reason: 'Quantity is wrong',
  amountDisputed: '400',
  ...over,
});

const resolving = (over: Record<string, string> = {}) => ({
  invoiceId: ID,
  holdId: HOLD,
  idempotencyKey: KEY,
  expectedVersion: '1',
  resolution: 'Credit note issued',
  ...over,
});

function answer(status: number, body: unknown = {}) {
  return Promise.resolve(new Response(JSON.stringify(body), { status }));
}

/** An error body exactly as the API's error filter emits it for an allow-listed code. */
const filtered = (code: string, message = 'Refused.') =>
  ErrorBodySchema.parse({ error: { code, message, correlationId: 'corr-1' } });

/** The hold the API answers, checked against the contract. */
const hold = InvoiceHoldDtoSchema.parse({
  id: HOLD,
  invoiceId: ID,
  kind: 'dispute',
  reason: 'Quantity is wrong',
  amountDisputed: '400.00',
  status: 'open',
  openedByName: 'Bina Finance',
  openedAt: '2026-12-06T06:00:00.000Z',
  resolvedByName: null,
  resolvedAt: null,
  resolution: null,
  version: 1,
});

const call = () => mocks.apiFetch.mock.calls[0] as [unknown, string, RequestInit];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't' });
  mocks.apiFetch.mockImplementation(() => answer(201, hold));
});

describe('openHoldAction', () => {
  it('opens a dispute with the page key and the amount, and an on-hold without one', async () => {
    const state = await openHoldAction(prev, form(opening()));
    expect(state).toEqual({ key: KEY, done: true, message: 'Invoice put on hold.' });
    const [, path, init] = call();
    expect(path).toBe(`/v1/receivables/invoices/${ID}/holds`);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe(KEY);
    expect(init.body).toBe(
      '{"kind":"dispute","reason":"Quantity is wrong","amountDisputed":"400"}',
    );

    mocks.apiFetch.mockClear();
    await openHoldAction(prev, form(opening({ kind: 'on_hold', amountDisputed: '' })));
    expect(JSON.parse(call()[2].body as string)).toEqual({
      kind: 'on_hold',
      reason: 'Quantity is wrong',
    });
  });

  it('refuses a missing kind, an empty or long reason and a bad amount without calling the API', async () => {
    const cases: [Record<string, string>, keyof NonNullable<HoldActionState['errors']>, string][] =
      [
        [{ kind: '' }, 'kind', 'Choose Dispute or On hold.'],
        [{ reason: '   ' }, 'reason', 'Say why this invoice is on hold.'],
        [{ reason: 'x'.repeat(1001) }, 'reason', 'Keep the reason under 1000 characters.'],
        [
          { amountDisputed: '0' },
          'amountDisputed',
          'Enter an amount above zero, with at most two decimals.',
        ],
        [
          { amountDisputed: '1.005' },
          'amountDisputed',
          'Enter an amount above zero, with at most two decimals.',
        ],
        [
          { amountDisputed: 'ten' },
          'amountDisputed',
          'Enter an amount above zero, with at most two decimals.',
        ],
      ];
    for (const [over, field, sentence] of cases) {
      const state = await openHoldAction(prev, form(opening(over)));
      expect(state.key).toBe(KEY);
      expect(state.errors?.[field]).toBe(sentence);
    }
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('words a 409 invoice_hold_open and invoice_not_open with a reload, rotating the key', async () => {
    mocks.apiFetch.mockImplementation(() => answer(409, filtered('invoice_hold_open')));
    const held = await openHoldAction(prev, form(opening()));
    expect(held).toMatchObject({
      error: 'This invoice already has an open hold. Reload to see it.',
      reload: true,
    });
    expect(held.key).not.toBe(KEY);

    mocks.apiFetch.mockImplementation(() => answer(409, filtered('invoice_not_open')));
    const paid = await openHoldAction(prev, form(opening()));
    expect(paid).toMatchObject({
      error: 'Nothing is owed on this invoice any more, so it cannot be put on hold.',
      reload: true,
    });
    expect(paid.key).not.toBe(KEY);
  });

  it('puts disputed_amount_too_high on the amount field', async () => {
    mocks.apiFetch.mockImplementation(() => answer(400, filtered('disputed_amount_too_high')));
    const state = await openHoldAction(prev, form(opening()));
    expect(state.errors?.amountDisputed).toBe('The disputed amount is more than the invoice owes.');
    expect(state.error).toBeUndefined();
  });
});

describe('resolveHoldAction', () => {
  it('resolves with the note and the version', async () => {
    mocks.apiFetch.mockImplementation(() => answer(200, { ...hold, status: 'resolved' }));
    const state = await resolveHoldAction(prev, form(resolving()));
    expect(state).toEqual({ key: KEY, done: true, message: 'Hold resolved.' });
    const [, path, init] = call();
    expect(path).toBe(`/v1/receivables/invoice-holds/${HOLD}/resolve`);
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe(KEY);
    expect(init.body).toBe('{"resolution":"Credit note issued","expectedVersion":1}');

    mocks.apiFetch.mockClear();
    const empty = await resolveHoldAction(prev, form(resolving({ resolution: '  ' })));
    expect(empty).toEqual({ key: KEY, errors: { resolution: 'Say how the hold was resolved.' } });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('words invoice_hold_resolved and a stale version with a reload', async () => {
    mocks.apiFetch.mockImplementation(() => answer(409, filtered('invoice_hold_resolved')));
    expect(await resolveHoldAction(prev, form(resolving()))).toMatchObject({
      error: 'This hold is already resolved. Reload to see it.',
      reload: true,
    });
    mocks.apiFetch.mockImplementation(() => answer(409, filtered('conflict')));
    expect(await resolveHoldAction(prev, form(resolving()))).toMatchObject({
      error: 'Someone changed this hold. Reload to see it.',
      reload: true,
    });
  });
});
