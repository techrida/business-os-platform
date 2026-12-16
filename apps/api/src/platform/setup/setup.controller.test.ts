import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../authz/decorators';
import { SetupController } from './setup.controller';

describe('SetupController', () => {
  it('the setup status route needs admin.settings.write', () => {
    const reflector = new Reflector();
    expect(reflector.get(CAN_KEY, SetupController.prototype.status)).toBe('admin.settings.write');
    expect(reflector.get(ANY_AUTHENTICATED_KEY, SetupController.prototype.status)).toBeUndefined();
    expect(Reflect.getMetadata(PATH_METADATA, SetupController)).toBe('v1/admin/setup-status');
  });
});
