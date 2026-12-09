import 'reflect-metadata';

import { ErrorBodySchema } from '@bos/contracts';
import { ForbiddenException, Logger, type ArgumentsHost } from '@nestjs/common';
import { expect, it, vi } from 'vitest';

import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';

it('preserves the not-requester refusal on the wire', () => {
  let status: number | undefined;
  let body: unknown;
  const req = { method: 'POST', path: '/v1/gl/config-changes/x/withdraw', headers: {} };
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
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  try {
    new ErrorBodyFilter().catch(
      new ForbiddenException({
        code: 'forbidden',
        message: 'Only the person who asked for this change can withdraw it',
        reason: 'not_requester',
      }),
      host,
    );
    expect(status).toBe(403);
    expect(ErrorBodySchema.parse(body).error.reason).toBe('not_requester');
  } finally {
    warn.mockRestore();
  }
});
