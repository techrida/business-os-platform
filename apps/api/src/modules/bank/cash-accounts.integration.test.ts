import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { CashAccountDtoSchema } from '@bos/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { BankBookService } from './bank-book.service';
import { CashAccountsController } from './cash-accounts.controller';
import { CashAccountsService } from './cash-accounts.service';
import { as, bankWorld, closeBankWorld, type BankWorld } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: BankWorld;
let accounts: CashAccountsController;

beforeAll(async () => {
  world = await bankWorld();
  const book = { balanceOf: () => Promise.resolve('0.00') } as unknown as BankBookService;
  const service = new CashAccountsService(world.db, world.caller, new AuditService(world.db), book);
  accounts = new CashAccountsController(service);
});

beforeEach(() => as(world, 'finance'));

afterAll(async () => {
  if (world) await closeBankWorld(world);
});

async function auditActions(entityId: string, action: string): Promise<number> {
  const result = await world.ownerPool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [entityId, action],
  );
  return Number(result.rows[0]?.count ?? 0);
}

describe('cash accounts', () => {
  it('A1 finance adds a cash account', async () => {
    const created = await accounts.create(randomUUID(), { name: 'Petty cash', currency: 'NPR' });
    expect(CashAccountDtoSchema.parse(created)).toEqual(created);
    expect(created).toMatchObject({
      name: 'Petty cash',
      currency: 'NPR',
      status: 'active',
      retiredAt: null,
      balance: '0.00',
    });
    expect(await auditActions(created.id, 'bank.cash_account.created')).toBe(1);
  });

  it('A2 refuses a second name that differs only in case', async () => {
    await accounts.create(randomUUID(), { name: 'Cash drawer', currency: 'NPR' });
    await expect(
      accounts.create(randomUUID(), { name: 'CASH DRAWER', currency: 'NPR' }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'cash_account_name_taken' },
    });
  });

  it('A3 renames with the right version only', async () => {
    const created = await accounts.create(randomUUID(), {
      name: 'Versioned cash',
      currency: 'NPR',
    });
    await expect(
      accounts.update(created.id, randomUUID(), {
        expectedVersion: created.version + 1,
        account: { name: 'Stale name' },
      }),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
    const updated = await accounts.update(created.id, randomUUID(), {
      expectedVersion: created.version,
      account: { name: 'Renamed cash' },
    });
    expect(updated).toMatchObject({ name: 'Renamed cash', version: created.version + 1 });
    expect(await auditActions(created.id, 'bank.cash_account.updated')).toBe(1);
  });

  it('A4 retires an empty account once', async () => {
    const created = await accounts.create(randomUUID(), { name: 'Empty cash', currency: 'NPR' });
    const retired = await accounts.retire(created.id, randomUUID(), {
      expectedVersion: created.version,
    });
    expect(retired.status).toBe('retired');
    expect(retired.retiredAt).not.toBeNull();
    expect(
      await accounts.retire(created.id, randomUUID(), { expectedVersion: created.version }),
    ).toEqual(retired);
    expect(await auditActions(created.id, 'bank.cash_account.retired')).toBe(1);
  });

  it('A5 refuses a custodian who is not an active user', async () => {
    await expect(
      accounts.create(randomUUID(), {
        name: 'Missing custodian',
        currency: 'NPR',
        custodianUserId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 422, response: { code: 'BANK_ACCOUNT_INVALID' } });
  });

  it('A6 lists cash accounts by name with custodian and balance', async () => {
    const custodian = world.users.accountant;
    const person = await world.ownerPool.query<{ display_name: string }>(
      'SELECT display_name FROM app.users WHERE id = $1',
      [custodian],
    );
    const later = await accounts.create(randomUUID(), { name: 'z Cash ordering', currency: 'NPR' });
    const earlier = await accounts.create(randomUUID(), {
      name: 'a Cash ordering',
      currency: 'NPR',
      custodianUserId: custodian,
    });
    const listed = await accounts.list();
    const rows = listed.filter((row) => row.id === earlier.id || row.id === later.id);
    expect(rows.map((row) => row.id)).toEqual([earlier.id, later.id]);
    expect(rows[0]).toMatchObject({ custodianName: person.rows[0]!.display_name, balance: '0.00' });
  });
});
