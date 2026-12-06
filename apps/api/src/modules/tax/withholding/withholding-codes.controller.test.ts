// The withholding code routes carry their permissions: the editor list and every write are behind
// settings.finance.write; the bill-entry lookup stays any-authenticated with the any-of check in the service.
import 'reflect-metadata';

import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { WithholdingCodesController } from './withholding-codes.controller';

describe('WithholdingCodesController', () => {
  it('guards every write and the editor list with settings.finance.write', () => {
    const proto = WithholdingCodesController.prototype;
    for (const method of [proto.listAll, proto.create, proto.update, proto.retire]) {
      expect(Reflect.getMetadata(CAN_KEY, method)).toBe('settings.finance.write');
    }
    expect(Reflect.getMetadata(CAN_KEY, proto.listCurrent)).toBeUndefined();
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, proto.listCurrent)).toBe(true);
  });
});
