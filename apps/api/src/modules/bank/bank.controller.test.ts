import 'reflect-metadata';

import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../platform/authz/decorators';
import { BankController } from './bank.controller';
import { CashAccountsController } from './cash-accounts.controller';
import { ReceiptDepositsController } from './receipt-deposits.controller';

const routePermissions = [
  [CashAccountsController, 'list', 'bank.read'],
  [CashAccountsController, 'create', 'settings.finance.write'],
  [CashAccountsController, 'update', 'settings.finance.write'],
  [CashAccountsController, 'retire', 'settings.finance.write'],
  [BankController, 'accounts', 'bank.read'],
  [BankController, 'accountBook', 'bank.read'],
  [BankController, 'markPayroll', 'settings.finance.write'],
  [BankController, 'listEntries', 'bank.read'],
  [BankController, 'recordEntry', 'bank.entry.record'],
  [BankController, 'confirmEntry', 'bank.entry.confirm'],
  [BankController, 'reverseEntry', 'bank.entry.confirm'],
  [BankController, 'listCheques', 'bank.read'],
  [BankController, 'registerCheque', 'bank.entry.record'],
  [BankController, 'clearCheque', 'bank.entry.record'],
  [BankController, 'bounceCheque', 'bank.entry.confirm'],
  [BankController, 'cancelCheque', 'bank.entry.record'],
  [ReceiptDepositsController, 'listUnassigned', 'payment.read'],
  [ReceiptDepositsController, 'assign', 'payment.verify'],
] as const;

describe('bank route permissions and request keys', () => {
  it('H1 puts the permission of section 8 on every route', () => {
    for (const [controller, method, permission] of routePermissions) {
      const prototype = controller.prototype as unknown as Record<string, unknown>;
      const handler = prototype[method];
      if (typeof handler !== 'function') throw new Error(`${controller.name}.${method} is missing`);
      expect(Reflect.getMetadata(CAN_KEY, handler), `${controller.name}.${method}`).toBe(
        permission,
      );
    }
  });

  it('H2 needs an Idempotency-Key on writes', () => {
    const service = { create: vi.fn() };
    const controller = new CashAccountsController(service as never);
    expect(() => controller.create(undefined, { name: 'Cash drawer', currency: 'NPR' })).toThrow(
      BadRequestException,
    );
    expect(service.create).not.toHaveBeenCalled();
  });
});
