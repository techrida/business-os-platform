// Unit test for AlertsController with a fake service: every route needs admin.alerts.write (deny by default), the
// test route answers 200, and each handler hands the request's scope and actor to the service.
import 'reflect-metadata';

import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import type { AlertSettingsService } from './alerts-settings.service';
import { AlertsController } from './alerts.controller';

const scope = { tenantId: 't-1', organizationId: 'o-1' };
const actor = { kind: 'user' as const, id: 'u-1', correlationId: 'c-1' };

vi.mock('../db/tx', () => ({ requestTx: () => ({ scope, actor }) }));

describe('AlertsController', () => {
  it('every alerts route needs admin.alerts.write; the test answers 200', async () => {
    const reflector = new Reflector();
    for (const handler of [
      AlertsController.prototype.get,
      AlertsController.prototype.update,
      AlertsController.prototype.test,
    ]) {
      expect(reflector.get(CAN_KEY, handler)).toBe('admin.alerts.write');
      expect(reflector.get(ANY_AUTHENTICATED_KEY, handler)).toBeUndefined();
    }
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, AlertsController.prototype.test)).toBe(200);

    const fake = {
      getSettings: vi.fn().mockResolvedValue({ webhookSet: false }),
      updateSettings: vi.fn().mockResolvedValue({ webhookSet: true }),
      sendTest: vi.fn().mockResolvedValue({ ok: true, error: null }),
    };
    const controller = new AlertsController(fake as unknown as AlertSettingsService);
    const body = { botName: 'Ops' };

    await expect(controller.get()).resolves.toEqual({ webhookSet: false });
    expect(fake.getSettings).toHaveBeenCalledExactlyOnceWith(scope, actor);
    await expect(controller.update(body)).resolves.toEqual({ webhookSet: true });
    expect(fake.updateSettings).toHaveBeenCalledExactlyOnceWith(scope, actor, body);
    await expect(controller.test()).resolves.toEqual({ ok: true, error: null });
    expect(fake.sendTest).toHaveBeenCalledExactlyOnceWith(scope, actor);
  });
});
