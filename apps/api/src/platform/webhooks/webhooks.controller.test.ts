// Unit test for WebhooksController with a fake service (unit X-S04): each route carries its permission (deny by
// default) and status code, a change needs an idempotency key, and input is checked before the service runs.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.controller.test.ts
import { BadRequestException } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import { WebhooksController } from './webhooks.controller';
import type { WebhooksService } from './webhooks.service';

const ID = '3f2b8c1e-9d4a-4e6b-8a57-1c2d3e4f5a6b';

function setup() {
  const fake = {
    list: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    sendTest: vi.fn(),
    listDeliveries: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    replay: vi.fn(),
  };
  return { fake, controller: new WebhooksController(fake as unknown as WebhooksService) };
}

/** A sync throw and a rejected promise both end up as a rejection. */
const run = (fn: () => unknown): Promise<unknown> => Promise.resolve().then(fn);

const P = WebhooksController.prototype;
const ROUTES = {
  list: P.list,
  create: P.create,
  update: P.update,
  remove: P.remove,
  sendTest: P.sendTest,
  listDeliveries: P.listDeliveries,
  replay: P.replay,
};

describe('WebhooksController', () => {
  it.each([
    ['list', 'integrations.webhooks.read'],
    ['listDeliveries', 'integrations.webhooks.read'],
    ['create', 'integrations.webhooks.write'],
    ['update', 'integrations.webhooks.write'],
    ['remove', 'integrations.webhooks.write'],
    ['sendTest', 'integrations.webhooks.write'],
    ['replay', 'integrations.webhooks.replay'],
  ] as const)('H1 %s asks for %s', (route, permission) => {
    const reflector = new Reflector();
    expect(reflector.get(CAN_KEY, ROUTES[route])).toBe(permission);
    // Not open to every signed-in user.
    expect(reflector.get(ANY_AUTHENTICATED_KEY, ROUTES[route])).toBeUndefined();
  });

  it('H2 answers 204 on delete, 200 on test, 201 on replay', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.remove)).toBe(204);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.sendTest)).toBe(200);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.replay)).toBe(201);
    // Nest's POST default (201).
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, P.create)).toBeUndefined();
  });

  it('H3 a change, a delete and a replay need an idempotency key', async () => {
    const { fake, controller } = setup();
    await expect(
      run(() => controller.update(ID, undefined, { version: 1, name: 'a' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(() => controller.remove(ID, undefined))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(run(() => controller.replay(ID, undefined))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.update).not.toHaveBeenCalled();
    expect(fake.remove).not.toHaveBeenCalled();
    expect(fake.replay).not.toHaveBeenCalled();
    await expect(run(() => controller.update(ID, 'k1', { version: 1 }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fake.update).not.toHaveBeenCalled();
  });

  it('H4 wraps the list and reads the delivery query', async () => {
    const { fake, controller } = setup();
    await expect(controller.list()).resolves.toEqual({ items: [] });
    await controller.listDeliveries(ID, {});
    expect(fake.listDeliveries).toHaveBeenCalledWith(ID, { limit: 25, offset: 0 });
  });
});
