import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import type { LedgerService } from '../../ledger/ledger.service';
import { VendorBillsService } from '../../payables/bills/vendor-bills.service';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { VendorPayeeHandler } from '../vendor-payee.handler';

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export function createPayoutsStaffHelpers(deps: {
  getDb: () => Db;
  getScope: () => TxScope;
  ledger: LedgerService;
  roleMembers: Map<string, Partial<Record<RoleKey, string[]>>>;
  now: Date;
  correlationId?: string;
}) {
  const correlationId = deps.correlationId ?? 'payouts-test';

  function staffCaller(userId: string, role: RoleKey) {
    const scope = deps.getScope();
    const principal: Principal = {
      userId,
      zitadelUserId: `z-${userId}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [role],
      departmentId: null,
      status: 'active',
      grants: grantsOf(role),
    };
    const caller = {
      current: () => ({
        scope,
        actor: { kind: 'user' as const, id: userId, correlationId },
        principal,
      }),
    };
    const authz = {
      assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
        const decision = can(principal, action, ref);
        if (!decision.allowed) {
          throw new Error(`test role ${role} lacks ${action}: ${decision.reason}`);
        }
      },
    };
    return { caller, authz };
  }

  const directory = {
    userIdsWithRole: (w: TxScope, role: RoleKey) =>
      Promise.resolve(deps.roleMembers.get(w.tenantId)?.[role] ?? []),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };

  function payoutsAs(userId: string, role: RoleKey): PayoutsService {
    const db = deps.getDb();
    const { caller, authz } = staffCaller(userId, role);
    const audit = new AuditService(db);
    const notify = new NotifyService(db, {} as CoreConfig, directory, {
      add: () => Promise.resolve(),
    } as never);
    const service = new PayoutsService(
      db,
      audit,
      authz as unknown as AuthzService,
      caller,
      {} as never,
      new EventsService(),
      deps.ledger,
      new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
      notify,
      new NumberingService(),
      new PayoutReadService(db),
    );
    service.registerPayeeHandler(new VendorPayeeHandler(deps.ledger));
    return service;
  }

  function billsAs(userId: string): VendorBillsService {
    const db = deps.getDb();
    const { caller } = staffCaller(userId, 'accountant');
    const audit = new AuditService(db);
    const notify = {
      notifyUser: vi.fn(() => Promise.resolve(undefined)),
      notifyRole: vi.fn(() => Promise.resolve(undefined)),
    };
    const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => deps.now);
    return new VendorBillsService(
      db,
      approvals,
      audit,
      new SettingsService(db),
      caller,
      () => deps.now,
      deps.ledger,
    );
  }

  return { staffCaller, directory, payoutsAs, billsAs };
}
