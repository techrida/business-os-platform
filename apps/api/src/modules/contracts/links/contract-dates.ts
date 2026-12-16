import { contractVersions, contracts, scoped } from '@bos/db';
import { and, asc, eq, gte, isNotNull, isNull, lte, lt, or, sql } from 'drizzle-orm';
import { kathmanduDateString } from '@bos/locale';

import type { AuditService } from '../../../platform/audit/audit.service';
import type { TenantRunner } from '../../../platform/db/tenant-run';
import { READ_ONLY, type Actor, type TxScope } from '../../../platform/db/tx';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { addDays } from '../../quotations/expiry/quotation-expiry.sweeper';
import { CONTRACT_SIGNING_BATCH } from '../esign/contract-signing.sweeper';
import { CONTRACT_END_NOTICE_DAYS } from './links.constants';

export interface ContractDatesDeps {
  tenants: TenantRunner;
  audit: AuditService;
  notify: NotifyService;
}

export interface ContractDatesResult {
  started: number;
  ended: number;
  endNotices: number;
}

/**
 * Where a contract with a signed current version (status draft) or an active one goes on `today`, or null to stay.
 * Pure. Dates are YYYY-MM-DD strings, compared as strings.
 */
export function nextContractStatus(
  contract: {
    status: 'draft' | 'active';
    effectiveFrom: string | null;
    effectiveTo: string | null;
  },
  today: string,
): 'active' | 'expired' | null {
  if (contract.effectiveTo !== null && contract.effectiveTo < today) return 'expired';
  if (
    contract.status === 'draft' &&
    (contract.effectiveFrom === null || contract.effectiveFrom <= today)
  ) {
    return 'active';
  }
  return null;
}

export function applyContractStatus(
  tx: DbTransaction,
  scope: TxScope,
  audit: AuditService,
  input: {
    contractId: string;
    from: 'draft' | 'active';
    to: 'active' | 'expired';
    now: Date;
    meta: Record<string, unknown>;
  },
): Promise<boolean> {
  return (async () => {
    const [row] = await tx
      .update(contracts)
      .set({
        status: input.to,
        updatedAt: input.now,
        version: sql`${contracts.version} + 1`,
      })
      .where(
        scoped(scope).where(
          contracts,
          and(eq(contracts.id, input.contractId), eq(contracts.status, input.from)),
        ),
      )
      .returning({ id: contracts.id });
    if (row === undefined) return false;

    await audit.record(tx, {
      action: input.to === 'active' ? 'contract.activated' : 'contract.expired',
      entityType: 'contracts',
      entityId: input.contractId,
      before: { status: input.from },
      after: { status: input.to },
      meta: input.meta,
    });
    return true;
  })();
}

export async function runContractDates(
  deps: ContractDatesDeps,
  tenantScope: TxScope,
  actor: Actor,
  now: Date,
): Promise<ContractDatesResult> {
  const today = kathmanduDateString(now);
  const result: ContractDatesResult = { started: 0, ended: 0, endNotices: 0 };

  const starts = await deps.tenants.runInTenant(
    tenantScope,
    actor,
    async (tx) =>
      await tx
        .select({
          id: contracts.id,
          tenantId: contracts.tenantId,
          organizationId: contracts.organizationId,
          effectiveFrom: contracts.effectiveFrom,
          effectiveTo: contracts.effectiveTo,
        })
        .from(contracts)
        .innerJoin(
          contractVersions,
          and(
            eq(contractVersions.tenantId, contracts.tenantId),
            eq(contractVersions.organizationId, contracts.organizationId),
            eq(contractVersions.id, contracts.currentVersionId),
          ),
        )
        .where(
          and(
            eq(contracts.tenantId, tenantScope.tenantId),
            eq(contracts.status, 'draft'),
            eq(contractVersions.status, 'signed'),
            isNotNull(contractVersions.signedCopyDocumentId),
            or(isNull(contracts.effectiveFrom), lte(contracts.effectiveFrom, today)),
          ),
        )
        .orderBy(asc(contracts.createdAt))
        .limit(CONTRACT_SIGNING_BATCH),
    READ_ONLY,
  );

  for (const row of starts) {
    const scope = { tenantId: row.tenantId, organizationId: row.organizationId };
    await deps.tenants.runInTenant(scope, actor, async (tx) => {
      const to = nextContractStatus(
        { status: 'draft', effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo },
        today,
      );
      if (to === null) return;
      const moved = await applyContractStatus(tx, scope, deps.audit, {
        contractId: row.id,
        from: 'draft',
        to,
        now,
        meta: { source: 'dates' },
      });
      if (!moved) return;
      if (to === 'active') result.started += 1;
      else result.ended += 1;
    });
  }

  const ends = await deps.tenants.runInTenant(
    tenantScope,
    actor,
    async (tx) =>
      await tx
        .select({
          id: contracts.id,
          tenantId: contracts.tenantId,
          organizationId: contracts.organizationId,
          effectiveTo: contracts.effectiveTo,
        })
        .from(contracts)
        .where(
          and(
            eq(contracts.tenantId, tenantScope.tenantId),
            eq(contracts.status, 'active'),
            isNotNull(contracts.effectiveTo),
            lt(contracts.effectiveTo, today),
          ),
        )
        .orderBy(asc(contracts.effectiveTo))
        .limit(CONTRACT_SIGNING_BATCH),
    READ_ONLY,
  );
  for (const row of ends) {
    const scope = { tenantId: row.tenantId, organizationId: row.organizationId };
    const moved = await deps.tenants.runInTenant(scope, actor, (tx) =>
      applyContractStatus(tx, scope, deps.audit, {
        contractId: row.id,
        from: 'active',
        to: 'expired',
        now,
        meta: { source: 'dates', effectiveTo: row.effectiveTo },
      }),
    );
    if (moved) result.ended += 1;
  }

  const notices = await deps.tenants.runInTenant(
    tenantScope,
    actor,
    async (tx) =>
      await tx
        .select({
          id: contracts.id,
          tenantId: contracts.tenantId,
          organizationId: contracts.organizationId,
          number: contracts.number,
          effectiveTo: contracts.effectiveTo,
        })
        .from(contracts)
        .where(
          and(
            eq(contracts.tenantId, tenantScope.tenantId),
            eq(contracts.status, 'active'),
            isNull(contracts.endNoticeSentAt),
            isNotNull(contracts.effectiveTo),
            gte(contracts.effectiveTo, today),
            lte(contracts.effectiveTo, addDays(today, CONTRACT_END_NOTICE_DAYS)),
          ),
        )
        .orderBy(asc(contracts.effectiveTo))
        .limit(CONTRACT_SIGNING_BATCH),
    READ_ONLY,
  );
  for (const row of notices) {
    const scope = { tenantId: row.tenantId, organizationId: row.organizationId };
    const sent = await deps.tenants.runInTenant(scope, actor, async (tx) => {
      const [updated] = await tx
        .update(contracts)
        .set({
          endNoticeSentAt: now,
          updatedAt: now,
          version: sql`${contracts.version} + 1`,
        })
        .where(
          scoped(scope).where(
            contracts,
            and(
              eq(contracts.id, row.id),
              isNull(contracts.endNoticeSentAt),
              eq(contracts.status, 'active'),
            ),
          ),
        )
        .returning({
          id: contracts.id,
          number: contracts.number,
          ownerUserId: contracts.ownerUserId,
          effectiveTo: contracts.effectiveTo,
        });
      if (updated === undefined) return false;
      const effectiveTo = updated.effectiveTo ?? row.effectiveTo;
      if (effectiveTo === null) throw new Error(`contract ${updated.id} has no effective end date`);
      await deps.notify.notifyUser(tx, {
        userId: updated.ownerUserId,
        title: `Contract ${updated.number} ends on ${effectiveTo}`,
        body: 'Renew it before then, or let it end on that day.',
        link: `/contracts/${updated.id}`,
        dedupeKey: `contract.ending:${updated.id}`,
      });
      await deps.audit.record(tx, {
        action: 'contract.end_notice_sent',
        entityType: 'contracts',
        entityId: updated.id,
        after: { effectiveTo, ownerUserId: updated.ownerUserId },
      });
      return true;
    });
    if (sent) result.endNotices += 1;
  }

  return result;
}
