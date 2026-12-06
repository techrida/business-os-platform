// The two payout 403s reach the browser with their reason (P7 unit F11, lead ruling): the recorder who confirms is
// refused with reason `separation_of_duties`, an update or withdraw by someone else with reason `not_recorder`; a
// plain 403 carries no reason, so the workspace keeps its generic permission text for it.
import 'reflect-metadata';

import { ErrorBodySchema } from '@bos/contracts';
import { ForbiddenException, Logger, type ArgumentsHost } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { notRecorder, selfVerification } from './payouts.service';

/** Runs the real filter against fake Express objects and returns the parsed body it would send. */
function sent(exception: unknown): {
  status: number | undefined;
  body: ReturnType<typeof ErrorBodySchema.parse>;
} {
  let status: number | undefined;
  let body: unknown;
  const req = { method: 'POST', path: '/v1/payouts/x/confirm', headers: {} };
  const res = {
    headersSent: false,
    setHeader: () => undefined,
    status(code: number) {
      status = code;
      return this;
    },
    json(value: unknown) {
      body = value;
    },
  };
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new ErrorBodyFilter().catch(exception, host);
  return { status, body: ErrorBodySchema.parse(body) };
}

describe('payout 403 reasons', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the recorder confirming is a 403 forbidden with reason separation_of_duties', () => {
    const out = sent(selfVerification());
    expect(out.status).toBe(403);
    expect(out.body.error.code).toBe('forbidden');
    expect(out.body.error.reason).toBe('separation_of_duties');
  });

  it('someone other than the recorder changing or withdrawing is a 403 forbidden with reason not_recorder', () => {
    const out = sent(notRecorder());
    expect(out.status).toBe(403);
    expect(out.body.error.code).toBe('forbidden');
    expect(out.body.error.reason).toBe('not_recorder');
  });

  it('a plain missing-permission 403 carries no reason', () => {
    const out = sent(new ForbiddenException({ code: 'forbidden', message: 'no grant' }));
    expect(out.status).toBe(403);
    expect(out.body.error.code).toBe('forbidden');
    expect(out.body.error.reason).toBeUndefined();
  });
});
