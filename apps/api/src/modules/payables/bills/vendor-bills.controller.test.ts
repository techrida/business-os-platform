// Guard test of the purchase VAT register route (payables#2): it sits under its own grant, never a wider one, and
// the procurement role does not hold that grant by default.
import 'reflect-metadata';

import { DEFAULT_ROLE_PERMISSIONS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../../platform/authz/decorators';
import { VendorBillsController } from './vendor-bills.controller';

describe('the purchase VAT register route', () => {
  it('the purchase VAT register needs payables.vat_register.read and nothing wider', () => {
    const h = VendorBillsController.prototype.vatRegister;
    expect(Reflect.getMetadata('path', h)).toBe('vat-register');
    expect(Reflect.getMetadata(CAN_KEY, h)).toBe('payables.vat_register.read');
    expect(Reflect.getMetadata(ANY_AUTHENTICATED_KEY, h)).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.procurement['payables.vat_register.read']).toBeUndefined();
  });
});
