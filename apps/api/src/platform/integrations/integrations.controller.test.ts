// Unit test for the integrations routes with a fake service (unit X-S06): each route carries its permission or
// @Public and its status code, writes need an Idempotency-Key except "test", and input is parsed before the service
// runs. Run with: pnpm --filter @bos/api exec vitest run src/platform/integrations/integrations.controller.test.ts
import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY } from '../auth/public.decorator';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import type { DbTransaction } from '../db/db.module';
import { IntegrationsInboundController } from './integrations-inbound.controller';
import { IntegrationsController } from './integrations.controller';
import type { IntegrationsService } from './integrations.service';

const ID = '3f2b8c1e-9d4a-4e6b-8a57-1c2d3e4f5a6b';
const SCOPE = { tenantId: 't', organizationId: 'o' };
const ACTOR = { kind: 'user' as const, id: 'u1', correlationId: 'corr' };

function setup() {
  const fake = {
    listAdapters: vi.fn().mockReturnValue([]),
    listConnections: vi.fn().mockResolvedValue([]),
    createConnection: vi.fn().mockResolvedValue({}),
    updateConnection: vi.fn().mockResolvedValue({}),
    testConnection: vi.fn().mockResolvedValue({ ok: true, error: null, status: 'active' }),
    listCalls: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    retryCall: vi.fn().mockResolvedValue({}),
    command: vi.fn(
      (
        _scope: unknown,
        _actor: unknown,
        _command: string,
        _key: string,
        _body: unknown,
        _status: number,
        work: (tx: DbTransaction) => Promise<unknown>,
      ) => work({} as DbTransaction),
    ),
  };
  const caller = { current: () => ({ scope: SCOPE, actor: ACTOR }) };
  const controller = new IntegrationsController(
    fake as unknown as IntegrationsService,
    caller,
  );
  return { fake, controller };
}

/** A sync throw and a rejected promise both end up as a rejection. */
const run = (fn: () => unknown): Promise<unknown> => Promise.resolve().then(fn);

const P = IntegrationsController.prototype;
const ROUTES = {
  listAdapters: P.listAdapters,
  listConnections: P.listConnections,
  createConnection: P.createConnection,
  updateConnection: P.updateConnection,
  testConnection: P.testConnection,
  listCalls: P.listCalls,
  retryCall: P.retryCall,
};

describe('IntegrationsController', () => {
  it.each([
    ['listAdapters', 'integrations.connections.read'],
    ['listConnections', 'integrations.connections.read'],
    ['listCalls', 'integrations.connections.read'],
    ['createConnection', 'integrations.connections.write'],
    ['updateConnection', 'integrations.connections.write'],
    ['testConnection', 'integrations.connections.write'],
    ['retryCall', 'integrations.connections.write'],
  ] as const)('H1 %s asks for %s', (route, permission) => {
    const reflector = new Reflector();
    expect(reflector.get(CAN_KEY, ROUTES[route])).toBe(permission);
    expect(reflector.get(ANY_AUTHENTICATED_KEY, ROUTES[route])).toBeUndefined();
    expect(reflector.get(IS_PUBLIC_KEY, ROUTES[route])).toBeUndefined();
  });

  it('H1 the inbound route is @Public and asks for no permission', () => {
    const handler = IntegrationsInboundController.prototype.receive;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(CAN_KEY, handler)).toBeUndefined();
  });

  it('H2 writes need an Idempotency-Key except test', async () => {
    const { fake, controller } = setup();
    const body = { adapterKey: 'echo', name: 'Bank', config: {} };
    await expect(run(() => controller.createConnection(undefined, body))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      run(() => controller.updateConnection(ID, undefined, { version: 1 })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(() => controller.retryCall(ID, undefined))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.command).not.toHaveBeenCalled();
    await controller.testConnection(ID);
    expect(fake.testConnection).toHaveBeenCalledWith(SCOPE, ACTOR, ID);

    await controller.createConnection('k1', body);
    expect(fake.command).toHaveBeenLastCalledWith(
      SCOPE,
      ACTOR,
      'integrations.connection.create',
      'k1',
      body,
      201,
      expect.any(Function),
    );
    expect(fake.createConnection).toHaveBeenCalledWith(expect.anything(), body, 'u1');
    await controller.updateConnection(ID, 'k2', { version: 1, name: 'B' });
    expect(fake.command).toHaveBeenLastCalledWith(
      SCOPE,
      ACTOR,
      'integrations.connection.update',
      'k2',
      { id: ID, version: 1, name: 'B' },
      200,
      expect.any(Function),
    );
    await controller.retryCall(ID, 'k3');
    expect(fake.command).toHaveBeenLastCalledWith(
      SCOPE,
      ACTOR,
      'integrations.call.retry',
      'k3',
      { id: ID },
      200,
      expect.any(Function),
    );
    expect(fake.retryCall).toHaveBeenCalledWith(expect.anything(), ID);
  });

  it('H3 bodies and queries are parsed', async () => {
    const { fake, controller } = setup();
    await expect(
      run(() =>
        controller.createConnection('k1', { adapterKey: 'echo', name: 'Bank', config: {}, x: 1 }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(() => controller.listCalls(ID, { limit: '0' }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.command).not.toHaveBeenCalled();
    expect(fake.listCalls).not.toHaveBeenCalled();
    await expect(controller.listCalls(ID, {})).resolves.toEqual({ items: [], total: 0 });
    expect(fake.listCalls).toHaveBeenCalledWith(SCOPE, ID, { limit: 25, offset: 0 });
    await expect(controller.listConnections()).resolves.toEqual({ items: [] });
    expect(controller.listAdapters()).toEqual({ items: [] });
  });

  it('H4 create answers 201 and actions 200', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.createConnection)).toBe(201);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.testConnection)).toBe(200);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.retryCall)).toBe(200);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, IntegrationsInboundController.prototype.receive),
    ).toBe(204);
  });
});
