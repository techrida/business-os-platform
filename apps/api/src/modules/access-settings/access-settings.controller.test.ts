import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { AccessSettingsController } from './access-settings.controller';

describe('GET /v1/admin/access/people', () => {
  it('needs admin.roles.read', () => {
    expect(Reflect.getMetadata(CAN_KEY, AccessSettingsController.prototype.listPeople)).toBe(
      'admin.roles.read',
    );
  });
});
