import 'reflect-metadata';

import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthenticatedRequest } from '../../platform/auth/claims';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { MySessionsController } from './my-sessions.controller';
import { MySessionsService } from './my-sessions.service';

const sessions = {
  list: vi.fn(),
  revoke: vi.fn(),
  revokeOthers: vi.fn(),
  signIns: vi.fn(),
  recordSignIn: vi.fn(),
};
const verifier = {
  verifyIdToken: vi.fn(),
};

let app: INestApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [MySessionsController],
    providers: [
      { provide: MySessionsService, useValue: sessions },
      { provide: JwtVerifier, useValue: verifier },
    ],
  }).compile();

  app = moduleRef.createNestApplication({ logger: false });
  app.use((req: AuthenticatedRequest, _res: unknown, next: () => void) => {
    req.auth = { userId: 'user-1' } as NonNullable<AuthenticatedRequest['auth']>;
    next();
  });
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.init();
});

afterAll(async () => {
  await app?.close();
});

beforeEach(() => {
  for (const fn of Object.values(sessions)) fn.mockReset().mockResolvedValue(undefined);
  verifier.verifyIdToken
    .mockReset()
    .mockResolvedValue({ auth_time: Math.floor(Date.now() / 1000) });
  sessions.list.mockResolvedValue([]);
  sessions.revokeOthers.mockResolvedValue({ revoked: 0 });
  sessions.signIns.mockResolvedValue([]);
});

const http = () => request(app.getHttpServer() as Server);

describe('Cache-Control', () => {
  it('returns no-store from every sessions and sign-ins route', async () => {
    const responses = [
      await http().get('/v1/me/sessions'),
      await http()
        .post(
          '/v1/me/sessions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/revoke',
        )
        .set('x-bos-id-token', 'aaa.bbb.ccc'),
      await http().post('/v1/me/sessions/revoke-others').set('x-bos-id-token', 'aaa.bbb.ccc'),
      await http().get('/v1/me/sign-ins'),
      await http().post('/v1/me/sign-ins').send({ occurredAt: '2026-12-15T00:00:00.000Z' }),
    ];

    expect(responses.map((response) => response.status)).toEqual([200, 204, 200, 200, 204]);
    expect(responses.map((response) => response.headers['cache-control'])).toEqual(
      Array.from({ length: 5 }, () => 'no-store'),
    );
  });

  it('requires a recent sign-in before either revoke service method runs', async () => {
    const one = await http().post(
      '/v1/me/sessions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/revoke',
    );
    const others = await http().post('/v1/me/sessions/revoke-others');

    expect(one.status).toBe(401);
    expect(one.body).toMatchObject({ error: { code: 'step_up_required' } });
    expect(others.status).toBe(401);
    expect(others.body).toMatchObject({ error: { code: 'step_up_required' } });
    expect(sessions.revoke).not.toHaveBeenCalled();
    expect(sessions.revokeOthers).not.toHaveBeenCalled();
  });
});
