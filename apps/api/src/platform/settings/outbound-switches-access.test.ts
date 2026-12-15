// Who may read and change the six outbound switches (card A-19): only a holder of admin.settings.write.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/settings/outbound-switches-access.test.ts
//
// The rule lives in settingEditors and the controller's editableKey, so this is a controller test with fakes (no
// database), the same shape as the per-key table in settings.controller.test.ts.
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  SETTINGS,
  SETTING_DEFAULTS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import type { RoleCache } from '../authz/role-cache';
import type { Db } from '../db/db.module';
import type { MoneyService } from './money.service';
import { SettingsController } from './settings.controller';
import type { SettingsService } from './settings.service';

const scope = { tenantId: 't-1', organizationId: 'o-1' };
const actor = { kind: 'user' as const, id: 'u-1', correlationId: 'c-1' };
const readinessQuery = { from: vi.fn(), where: vi.fn(), limit: vi.fn() };
const fakeTx = { fake: 'tx', execute: vi.fn(), select: vi.fn() };

vi.mock('../db/tx', () => ({
  requestTx: () => ({ scope, actor }),
  withTx: (_db: unknown, _scope: unknown, _actor: unknown, fn: (tx: unknown) => unknown) =>
    fn(fakeTx),
}));

let currentPrincipal: Principal;
vi.mock('../authz/principal', () => ({ principal: () => currentPrincipal }));

/** A staff principal holding what `role` holds by default, plus `extra` grants. */
function principalOf(role: RoleKey, extra: Partial<Record<Permission, Scope>> = {}): Principal {
  return {
    userId: 'a0000000-0000-4000-8000-000000000001',
    zitadelUserId: 'sub-1',
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'e0000000-0000-4000-8000-000000000001',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(
      Object.entries({ ...DEFAULT_ROLE_PERMISSIONS[role], ...extra }) as [Permission, Scope][],
    ),
  };
}

const fakeSettings = { getCurrent: vi.fn(), getLocked: vi.fn(), set: vi.fn() };
const fakeMoney = { setRate: vi.fn(), listRates: vi.fn() };

const KEYS = [
  'outbound.payment_reminders',
  'outbound.payment_notices',
  'outbound.customer_statement',
  'outbound.contract_signing',
  'outbound.vendor_emails',
  'outbound.vendor_payment_status',
] as const;

const finance = principalOf('finance', {
  'settings.fx_rate.write': 'all',
  'settings.finance.write': 'all',
});
const accountant = principalOf('accountant', { 'settings.finance.write': 'all' });
const founder = principalOf('founder');

/** 200 when the handler ran, 403 when it refused; any other error fails the test. */
async function outcome(run: () => Promise<unknown>): Promise<200 | 403> {
  try {
    await run();
    return 200;
  } catch (error) {
    if (error instanceof ForbiddenException) return 403;
    throw error;
  }
}

let controller: SettingsController;

beforeEach(() => {
  vi.resetAllMocks();
  fakeTx.execute.mockResolvedValue({ rows: [{ value: ['signatory-user'], version: 1 }] });
  fakeTx.select.mockReturnValue(readinessQuery);
  readinessQuery.from.mockReturnValue(readinessQuery);
  readinessQuery.where.mockReturnValue(readinessQuery);
  readinessQuery.limit.mockResolvedValue([{ id: 'confirmed-template' }]);
  currentPrincipal = founder;
  controller = new SettingsController(
    {} as Db,
    fakeSettings as unknown as SettingsService,
    fakeMoney as unknown as MoneyService,
    {} as RoleCache,
  );
});

describe('the six outbound switches', () => {
  it.each(KEYS)('%s defaults to off', (key) => {
    expect(SETTING_DEFAULTS[key]).toBe(false);
    expect(SETTINGS[key].safeParse(true).success).toBe(true);
    expect(SETTINGS[key].safeParse(false).success).toBe(true);
    expect(SETTINGS[key].safeParse('true').success).toBe(false);
  });

  it.each(KEYS)(
    '%s: a settings.finance.write holder without admin.settings.write is refused GET and PUT',
    async (key) => {
      expect(finance.grants.has('admin.settings.write')).toBe(false);
      expect(accountant.grants.has('admin.settings.write')).toBe(false);
      for (const caller of [finance, accountant]) {
        currentPrincipal = caller;
        await expect(
          outcome(() => controller.putSetting(key, { value: true, expectedVersion: null })),
        ).resolves.toBe(403);
        await expect(outcome(() => controller.getSetting(key))).resolves.toBe(403);
      }
      expect(fakeSettings.set).not.toHaveBeenCalled();
      expect(fakeSettings.getCurrent).not.toHaveBeenCalled();
    },
  );

  it.each(KEYS)('%s: the Founder reads and changes it', async (key) => {
    fakeSettings.getCurrent.mockResolvedValue({ value: false, version: null });
    fakeSettings.set.mockResolvedValue({ version: 1 });
    currentPrincipal = founder;
    await expect(
      outcome(() => controller.putSetting(key, { value: true, expectedVersion: null })),
    ).resolves.toBe(200);
    expect(fakeSettings.set).toHaveBeenCalledWith(fakeTx, key, true, {
      expectedVersion: null,
    });
    if (key === 'outbound.contract_signing') {
      expect(fakeTx.execute).toHaveBeenCalledTimes(1);
      expect(readinessQuery.limit).toHaveBeenCalledTimes(1);
    }
    await expect(controller.getSetting(key)).resolves.toEqual({
      key,
      value: false,
      version: null,
      writable: true,
    });
  });
});
