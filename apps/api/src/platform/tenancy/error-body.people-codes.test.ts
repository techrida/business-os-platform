// The People lane's named error codes (P7, H01; ruling 41) reach the client, each only on its own status.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/tenancy/error-body.people-codes.test.ts
import 'reflect-metadata';

import { ErrorBodySchema, PEOPLE_ERROR_CODES } from '@bos/contracts';
import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { ErrorBodyFilter } from './error-body.filter';

interface Captured {
  status?: number;
  body?: unknown;
  headers: Record<string, string>;
}

/** Runs the filter against fake Express objects and returns what it would have sent. */
function filter(
  exception: unknown,
  reqInit: { headers?: Record<string, string>; correlationId?: string } = {},
): Captured {
  const out: Captured = { headers: {} };
  const req = {
    method: 'GET',
    path: '/v1/thing',
    headers: reqInit.headers ?? {},
    correlationId: reqInit.correlationId,
  };
  const res = {
    headersSent: false,
    setHeader: (n: string, v: string) => {
      out.headers[n] = v;
    },
    status(code: number) {
      out.status = code;
      return this;
    },
    json(body: unknown) {
      out.body = body;
    },
  };
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new ErrorBodyFilter().catch(exception, host);
  return out;
}

describe('People error codes', () => {
  it('passes leave_overlap on a 409 with its message', () => {
    const out = filter(
      new ConflictException({
        code: 'leave_overlap',
        message: 'The dates overlap another leave request.',
      }),
    );
    expect(out.status).toBe(409);
    const body = ErrorBodySchema.parse(out.body);
    expect(body.error.code).toBe('leave_overlap');
    expect(body.error.message).toBe('The dates overlap another leave request.');
  });

  it('passes import_file_unreadable on a 422', () => {
    const out = filter(
      new UnprocessableEntityException({ code: 'import_file_unreadable', message: 'x' }),
    );
    expect(out.status).toBe(422);
    expect(ErrorBodySchema.parse(out.body).error.code).toBe('import_file_unreadable');
  });

  it('answers conflict for a People code thrown on the wrong status', () => {
    const out = filter(new BadRequestException({ code: 'leave_overlap' }));
    expect(out.status).toBe(400);
    expect(ErrorBodySchema.parse(out.body).error.code).toBe('bad_request');
  });

  it('every PEOPLE_ERROR_CODES entry is 409 except import_file_unreadable', () => {
    for (const [code, status] of Object.entries(PEOPLE_ERROR_CODES)) {
      expect([code, status]).toEqual([code, code === 'import_file_unreadable' ? 422 : 409]);
    }
  });
});
