import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { PartyReadinessService } from '../../parties/party-readiness.service';

/** A PartyReadinessService for hand-built invoice services; assertActionReady uses only the database. */
export function testInvoiceReadiness(db: Db): PartyReadinessService {
  return new PartyReadinessService(db, undefined as never, undefined as never);
}

export function createInvoiceCaller(getDefaultScope: () => TxScope) {
  const grantsOf = (role: RoleKey) =>
    new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
  const current: { userId: string; role: RoleKey; scope: TxScope | null } = {
    userId: '',
    role: 'accountant',
    scope: null,
  };
  const as = (userId: string, role: RoleKey) => {
    current.userId = userId;
    current.role = role;
  };
  const scopeNow = (): TxScope => current.scope ?? getDefaultScope();
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scopeNow(),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [current.role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(current.role),
  });
  const caller = {
    current: () => ({
      scope: scopeNow(),
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
      principal: principalNow(),
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const d = can(principalNow(), action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  } as unknown as AuthzService;

  return { current, as, scopeNow, principalNow, caller, authz };
}

/** A confirmed NPR order with 30 credit days and one billable 40% schedule line. */
export async function seedConfirmedOrder(
  db: Db,
  scope: TxScope,
  fixture: { customerPartyId: string; opportunityId: string; taxCodeVat13Id: string },
  soSeq: number,
  actorLabel: string,
): Promise<{ salesOrderId: string; advanceId: string }> {
  return withTx(db, scope, systemActor(actorLabel), async (tx) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await tx.execute<{ id: string }>(q)).rows[0]!.id;
    const quotationId = await one(
      sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`QT-${randomUUID().slice(0, 8)}`},
                  ${fixture.customerPartyId}, ${fixture.opportunityId}) RETURNING id`,
    );
    const versionId = await one(
      sql`INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`,
    );
    const salesOrderId = await one(
      sql`INSERT INTO app.sales_orders (tenant_id, organization_id, number, seq, fiscal_year, customer_party_id,
            quotation_id, quotation_version_id, status, currency, subtotal, discount_amount, taxable_amount, tax_amount,
            total, fx_rate, amount_npr, credit_days, confirmed_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`SO-2083/84-${String(soSeq).padStart(5, '0')}`}, ${soSeq},
            '2083/84', ${fixture.customerPartyId}, ${quotationId}, ${versionId}, 'confirmed', 'NPR', 4465000.00, 0,
            4465000.00, 580450.00, 5045450.00, 1, 5045450.00, 30, now()) RETURNING id`,
    );
    await tx.execute(
      sql`INSERT INTO app.sales_order_tax_summary (tenant_id, organization_id, sales_order_id, tax_code_id, label, rate, base, tax)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${salesOrderId}, ${fixture.taxCodeVat13Id}, 'VAT 13%', 13, 4465000.00, 580450.00)`,
    );
    const advanceId = await one(
      sql`INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, "trigger", percent, amount, amount_npr, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${salesOrderId}, 1, 'Advance 40%', 'advance', 40, 2018180.00, 2018180.00, 'billable') RETURNING id`,
    );
    await one(
      sql`INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, "trigger", percent, amount, amount_npr, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${salesOrderId}, 2, 'Final 60%', 'delivery', 60, 3027270.00, 3027270.00, 'planned') RETURNING id`,
    );
    return { salesOrderId, advanceId };
  });
}
