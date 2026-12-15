import {
  ASSET_DISPOSAL_DOCUMENT_TYPE,
  type AssetDepreciationScheduleDto,
  type AssetDisposalDto,
  type DisposeAssetBody,
} from '@bos/contracts';
import {
  assetAssignments,
  assetClasses,
  assetDepreciationLines,
  assetDepreciationRuns,
  assetDisposals,
  companyBankAccounts,
  fixedAssets,
  fiscalPeriods,
} from '@bos/db';
import { Dec, moneyToString } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { ApprovalsService } from '../../approvals/requests.service';
import { AssetDepreciationError } from '../depreciation/asset-depreciation.errors';
import { disposalFigures, projectSchedule, residualOf } from '../depreciation/depreciation';
import { AssetDisposalsCaller } from './asset-disposals.caller';
import { LedgerService } from '../../ledger/ledger.service';
import { kathmanduDay } from '../../receivables/receivables.rules';

type DisposalRow = typeof assetDisposals.$inferSelect;
type AssetRow = typeof fixedAssets.$inferSelect;

const notFound = (message: string) => new NotFoundException({ code: 'not_found', message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const invalidTransition = (message: string) => conflict('invalid_transition', message);
const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });

class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

function uniqueConstraint(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const row = current as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
      driverError?: unknown;
    };
    if (row.code === '23505' && typeof row.constraint === 'string') return row.constraint;
    current = row.driverError ?? row.cause;
  }
  return null;
}

function dto(row: DisposalRow): AssetDisposalDto {
  return {
    id: row.id,
    assetId: row.assetId,
    disposedOn: row.disposedOn,
    kind: row.kind,
    proceeds: row.proceeds,
    proceedsBankAccountId: row.proceedsBankAccountId,
    approvalRequestId: row.approvalRequestId,
    status: row.status,
    requestedBy: row.requestedBy,
    nbvNpr: row.nbvNpr,
    gainLossNpr: row.gainLossNpr,
    postedAt: row.postedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class AssetDisposalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AssetDisposalsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly ledger: LedgerService,
  ) {}

  async dispose(assetId: string, body: DisposeAssetBody, key: string): Promise<AssetDisposalDto> {
    const { scope, actor } = this.caller.current();
    try {
      return await this.command('asset_disposal.request', key, assetId, body, 202, async (tx) => {
        const proceeds = new Dec(body.proceeds);
        if (proceeds.lt(0)) throw badRequest('Proceeds cannot be negative');
        if (body.kind !== 'sale' && proceeds.gt(0)) throw badRequest('Only a sale has proceeds');
        if (body.disposedOn > kathmanduDay(new Date())) {
          throw badRequest('The disposal date cannot be after today');
        }

        if (body.kind === 'sale' && proceeds.gt(0)) {
          if (!body.proceedsBankAccountId) {
            throw badRequest('Choose the bank account the sale money went to');
          }
          const [bank] = await tx
            .select({ id: companyBankAccounts.id })
            .from(companyBankAccounts)
            .where(
              and(
                eq(companyBankAccounts.tenantId, scope.tenantId),
                eq(companyBankAccounts.organizationId, scope.organizationId),
                eq(companyBankAccounts.id, body.proceedsBankAccountId),
                eq(companyBankAccounts.status, 'active'),
              ),
            )
            .limit(1);
          if (!bank) throw badRequest('Choose the bank account the sale money went to');
        }

        const asset = await this.lockAsset(tx, scope, assetId);
        if (asset.version !== body.expectedVersion) {
          throw conflict('conflict', 'The record changed since you opened it');
        }
        if (asset.status !== 'active') {
          throw new AssetDepreciationError(
            'ASSET_NOT_ACTIVE',
            'Only an active asset can be disposed of',
          );
        }
        const [pending] = await tx
          .select({ id: assetDisposals.id })
          .from(assetDisposals)
          .where(
            and(
              eq(assetDisposals.tenantId, scope.tenantId),
              eq(assetDisposals.organizationId, scope.organizationId),
              eq(assetDisposals.assetId, asset.id),
              eq(assetDisposals.status, 'pending_approval'),
            ),
          )
          .limit(1);
        if (pending) {
          throw new AssetDepreciationError(
            'ASSET_DISPOSAL_PENDING',
            'A disposal of this asset is already waiting for approval',
          );
        }
        const [pendingRun] = await tx
          .select({ id: assetDepreciationRuns.id })
          .from(assetDepreciationLines)
          .innerJoin(
            assetDepreciationRuns,
            and(
              eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
              eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
              eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
            ),
          )
          .where(
            and(
              eq(assetDepreciationLines.tenantId, scope.tenantId),
              eq(assetDepreciationLines.organizationId, scope.organizationId),
              eq(assetDepreciationLines.assetId, asset.id),
              eq(assetDepreciationRuns.status, 'pending_approval'),
            ),
          )
          .limit(1);
        if (pendingRun) {
          throw invalidTransition('This asset is on a depreciation run waiting for approval');
        }
        const [lastRun] = await tx
          .select({ endDate: fiscalPeriods.endDate })
          .from(assetDepreciationLines)
          .innerJoin(
            assetDepreciationRuns,
            and(
              eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
              eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
              eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
            ),
          )
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
              eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
              eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
            ),
          )
          .where(
            and(
              eq(assetDepreciationLines.tenantId, scope.tenantId),
              eq(assetDepreciationLines.organizationId, scope.organizationId),
              eq(assetDepreciationLines.assetId, asset.id),
              eq(assetDepreciationRuns.status, 'posted'),
            ),
          )
          .orderBy(desc(fiscalPeriods.startDate))
          .limit(1);
        if (lastRun && body.disposedOn <= lastRun.endDate) {
          throw badRequest(
            `The asset was depreciated up to ${lastRun.endDate}; choose a later disposal date`,
          );
        }

        const [disposal] = await tx
          .insert(assetDisposals)
          .values({
            ...scope,
            assetId: asset.id,
            disposedOn: body.disposedOn,
            kind: body.kind,
            proceeds: body.kind === 'sale' ? body.proceeds : '0.00',
            proceedsBankAccountId:
              body.kind === 'sale' ? (body.proceedsBankAccountId ?? null) : null,
            status: 'pending_approval',
            requestedBy: actor.id,
          })
          .returning();
        if (!disposal) throw new Error('asset disposal insert returned no row');
        const approval = await this.approvals.submit(tx, {
          documentType: ASSET_DISPOSAL_DOCUMENT_TYPE,
          documentId: disposal.id,
          documentNumber: asset.number,
          title: `Dispose of ${asset.number} ${asset.name}`,
          snapshot: {
            assetNumber: asset.number,
            assetName: asset.name,
            kind: body.kind,
            disposedOn: body.disposedOn,
            proceeds: disposal.proceeds,
            costNpr: asset.cost,
          },
          facts: { amountNpr: asset.cost, kind: body.kind },
          requesterUserId: actor.id,
          submittedByUserId: actor.id,
          sodUserIds: [actor.id],
        });
        if (approval.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
        const [updated] = await tx
          .update(assetDisposals)
          .set({ approvalRequestId: approval.requestId, updatedAt: new Date() })
          .where(
            and(
              eq(assetDisposals.tenantId, scope.tenantId),
              eq(assetDisposals.organizationId, scope.organizationId),
              eq(assetDisposals.id, disposal.id),
            ),
          )
          .returning();
        if (!updated) throw new Error('asset disposal update returned no row');
        await this.audit.record(tx, {
          action: 'asset.disposal.requested',
          entityType: 'asset_disposal',
          entityId: disposal.id,
          meta: { assetId: asset.id, kind: body.kind, proceeds: disposal.proceeds },
        });
        return dto(updated);
      });
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: `This disposal cannot be submitted: ${error.reason}`,
        });
      }
      if (uniqueConstraint(error) === 'asset_disposals_tenant_org_asset_live_unique') {
        throw new AssetDepreciationError(
          'ASSET_DISPOSAL_PENDING',
          'A disposal of this asset is already waiting for approval',
        );
      }
      throw error;
    }
  }

  async latest(assetId: string): Promise<AssetDisposalDto | null> {
    const { scope, actor } = this.caller.current();
    const read = async (tx: DbTransaction) => {
      const [asset] = await tx
        .select({ id: fixedAssets.id })
        .from(fixedAssets)
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, assetId),
          ),
        )
        .limit(1);
      if (!asset) throw notFound('Asset not found');
      const [row] = await tx
        .select()
        .from(assetDisposals)
        .where(
          and(
            eq(assetDisposals.tenantId, scope.tenantId),
            eq(assetDisposals.organizationId, scope.organizationId),
            eq(assetDisposals.assetId, assetId),
          ),
        )
        .orderBy(desc(assetDisposals.createdAt), desc(assetDisposals.id))
        .limit(1);
      return row ? dto(row) : null;
    };
    return withTx(this.db, scope, actor, read, READ_ONLY);
  }

  async schedule(assetId: string): Promise<AssetDepreciationScheduleDto> {
    const { scope, actor } = this.caller.current();
    const read = async (tx: DbTransaction): Promise<AssetDepreciationScheduleDto> => {
      const [row] = await tx
        .select({ asset: fixedAssets, assetClass: assetClasses })
        .from(fixedAssets)
        .innerJoin(
          assetClasses,
          and(
            eq(assetClasses.tenantId, fixedAssets.tenantId),
            eq(assetClasses.organizationId, fixedAssets.organizationId),
            eq(assetClasses.id, fixedAssets.assetClassId),
          ),
        )
        .where(
          and(
            eq(fixedAssets.tenantId, scope.tenantId),
            eq(fixedAssets.organizationId, scope.organizationId),
            eq(fixedAssets.id, assetId),
          ),
        )
        .limit(1);
      if (!row) throw notFound('Asset not found');
      const asset = row.asset;
      const assetClass = row.assetClass;
      const postedRows = await tx
        .select({
          runId: assetDepreciationRuns.id,
          periodName: fiscalPeriods.name,
          endDate: fiscalPeriods.endDate,
          status: assetDepreciationRuns.status,
          amount: assetDepreciationLines.amount,
          closingNbv: assetDepreciationLines.closingNbv,
          startDate: fiscalPeriods.startDate,
        })
        .from(assetDepreciationLines)
        .innerJoin(
          assetDepreciationRuns,
          and(
            eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
            eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
            eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
          ),
        )
        .innerJoin(
          fiscalPeriods,
          and(
            eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
            eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
            eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
          ),
        )
        .where(
          and(
            eq(assetDepreciationLines.tenantId, scope.tenantId),
            eq(assetDepreciationLines.organizationId, scope.organizationId),
            eq(assetDepreciationLines.assetId, asset.id),
            inArray(assetDepreciationRuns.status, ['posted', 'reversed']),
          ),
        )
        .orderBy(asc(fiscalPeriods.startDate));
      const posted = postedRows.map((item) => ({
        runId: item.runId,
        periodName: item.periodName,
        endDate: item.endDate,
        status: item.status,
        amountNpr: item.amount,
        closingNbvNpr: item.closingNbv,
      }));
      let projected: AssetDepreciationScheduleDto['projected'] = [];
      if (asset.status === 'active') {
        const [postedTotal] = await tx
          .select({ amount: sql<string>`coalesce(sum(${assetDepreciationLines.amount}), 0)::text` })
          .from(assetDepreciationLines)
          .innerJoin(
            assetDepreciationRuns,
            and(
              eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
              eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
              eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
            ),
          )
          .where(
            and(
              eq(assetDepreciationLines.tenantId, scope.tenantId),
              eq(assetDepreciationLines.organizationId, scope.organizationId),
              eq(assetDepreciationLines.assetId, asset.id),
              eq(assetDepreciationRuns.status, 'posted'),
            ),
          );
        const openingNbv = moneyToString(
          new Dec(asset.cost).minus(asset.openingAccumulated).minus(postedTotal?.amount ?? '0'),
        );
        projected = projectSchedule(
          {
            cost: asset.cost,
            method: assetClass.method,
            usefulLifeMonths: assetClass.usefulLifeMonths,
            rateBp: assetClass.rateBp,
            residualPct: assetClass.residualPct,
          },
          openingNbv,
          12,
        );
      }
      return {
        assetId: asset.id,
        residualNpr: residualOf({
          cost: asset.cost,
          method: assetClass.method,
          usefulLifeMonths: assetClass.usefulLifeMonths,
          rateBp: assetClass.rateBp,
          residualPct: assetClass.residualPct,
        }),
        posted,
        projected,
      };
    };
    return withTx(this.db, scope, actor, read, READ_ONLY);
  }

  async decide(
    tx: DbTransaction,
    disposalId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const { scope } = ctx;
    const actor: Actor = {
      kind: ctx.actorKind as Actor['kind'],
      id: ctx.actorId,
      correlationId: `asset_disposal:${disposalId}`,
    };
    const disposal = await this.lockDisposal(tx, scope, disposalId, false);
    if (disposal.status === 'posted' && outcome === 'approved') return;
    if (disposal.status !== 'pending_approval') {
      throw invalidTransition('The disposal is not waiting for a decision');
    }
    if (outcome === 'returned' || outcome === 'rejected') {
      const [updated] = await tx
        .update(assetDisposals)
        .set({
          status: 'rejected',
          version: sql`${assetDisposals.version} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(assetDisposals.tenantId, scope.tenantId),
            eq(assetDisposals.organizationId, scope.organizationId),
            eq(assetDisposals.id, disposal.id),
          ),
        )
        .returning();
      if (updated) {
        await this.audit.record(tx, {
          action: 'asset.disposal.rejected',
          entityType: 'asset_disposal',
          entityId: disposal.id,
        });
      }
      return;
    }

    const asset = await this.lockAsset(tx, scope, disposal.assetId);
    const [pendingRun] = await tx
      .select({ periodName: fiscalPeriods.name })
      .from(assetDepreciationLines)
      .innerJoin(
        assetDepreciationRuns,
        and(
          eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
          eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
          eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
        ),
      )
      .innerJoin(
        fiscalPeriods,
        and(
          eq(fiscalPeriods.tenantId, assetDepreciationRuns.tenantId),
          eq(fiscalPeriods.organizationId, assetDepreciationRuns.organizationId),
          eq(fiscalPeriods.id, assetDepreciationRuns.fiscalPeriodId),
        ),
      )
      .where(
        and(
          eq(assetDepreciationLines.tenantId, scope.tenantId),
          eq(assetDepreciationLines.organizationId, scope.organizationId),
          eq(assetDepreciationLines.assetId, asset.id),
          eq(assetDepreciationRuns.status, 'pending_approval'),
        ),
      )
      .orderBy(asc(fiscalPeriods.startDate))
      .limit(1);
    if (pendingRun) {
      throw invalidTransition(`Decide the depreciation run of ${pendingRun.periodName} first`);
    }
    const [accumulatedLineTotal] = await tx
      .select({ amount: sql<string>`coalesce(sum(${assetDepreciationLines.amount}), 0)::text` })
      .from(assetDepreciationLines)
      .innerJoin(
        assetDepreciationRuns,
        and(
          eq(assetDepreciationRuns.tenantId, assetDepreciationLines.tenantId),
          eq(assetDepreciationRuns.organizationId, assetDepreciationLines.organizationId),
          eq(assetDepreciationRuns.id, assetDepreciationLines.runId),
        ),
      )
      .where(
        and(
          eq(assetDepreciationLines.tenantId, scope.tenantId),
          eq(assetDepreciationLines.organizationId, scope.organizationId),
          eq(assetDepreciationLines.assetId, asset.id),
          eq(assetDepreciationRuns.status, 'posted'),
        ),
      );
    const accumulated = moneyToString(
      new Dec(asset.openingAccumulated).plus(accumulatedLineTotal?.amount ?? '0'),
    );
    const figures = disposalFigures({ cost: asset.cost, accumulated, proceeds: disposal.proceeds });
    const components = [
      {
        key: 'cost',
        amount: asset.cost,
        amountNpr: asset.cost,
        link: { ownerType: 'asset_class', ownerId: asset.assetClassId },
        dims: { assetId: asset.id },
      },
      ...(new Dec(accumulated).gt(0)
        ? [
            {
              key: 'accumulated',
              amount: accumulated,
              amountNpr: accumulated,
              link: { ownerType: 'asset_class', ownerId: asset.assetClassId },
              dims: { assetId: asset.id },
            },
          ]
        : []),
      ...(new Dec(disposal.proceeds).gt(0) && disposal.proceedsBankAccountId
        ? [
            {
              key: 'proceeds',
              amount: disposal.proceeds,
              amountNpr: disposal.proceeds,
              link: { ownerType: 'company_bank_account', ownerId: disposal.proceedsBankAccountId },
            },
          ]
        : []),
      ...(new Dec(figures.gain).gt(0)
        ? [{ key: 'gain', amount: figures.gain, amountNpr: figures.gain }]
        : []),
      ...(new Dec(figures.loss).gt(0)
        ? [{ key: 'loss', amount: figures.loss, amountNpr: figures.loss }]
        : []),
    ];
    await this.ledger.recordPosting(tx, scope, actor, {
      eventType: 'finance.asset.disposed',
      sourceType: 'asset_disposal',
      sourceId: disposal.id,
      accountingDate: disposal.disposedOn,
      documentDate: disposal.disposedOn,
      documentNumber: asset.number,
      currency: 'NPR',
      fxRate: '1',
      components,
    });
    const now = new Date();
    await tx
      .update(assetDisposals)
      .set({
        status: 'posted',
        postedAt: now,
        nbvNpr: figures.nbv,
        gainLossNpr: figures.gainLoss,
        version: sql`${assetDisposals.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(assetDisposals.tenantId, scope.tenantId),
          eq(assetDisposals.organizationId, scope.organizationId),
          eq(assetDisposals.id, disposal.id),
        ),
      );
    await tx
      .update(fixedAssets)
      .set({
        status: 'disposed',
        disposedOn: disposal.disposedOn,
        version: sql`${fixedAssets.version} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.id, asset.id),
        ),
      );
    await tx
      .update(assetAssignments)
      .set({
        toDate: sql`greatest(${assetAssignments.fromDate}, ${disposal.disposedOn})`,
        updatedAt: now,
      })
      .where(
        and(
          eq(assetAssignments.tenantId, scope.tenantId),
          eq(assetAssignments.organizationId, scope.organizationId),
          eq(assetAssignments.assetId, asset.id),
          sql`${assetAssignments.toDate} IS NULL`,
        ),
      );
    await this.audit.record(tx, {
      action: 'asset.disposal.posted',
      entityType: 'asset_disposal',
      entityId: disposal.id,
      meta: { nbvNpr: figures.nbv, gainLossNpr: figures.gainLoss },
    });
  }

  private async lockAsset(tx: DbTransaction, scope: TxScope, id: string): Promise<AssetRow> {
    const [asset] = await tx
      .select()
      .from(fixedAssets)
      .where(
        and(
          eq(fixedAssets.tenantId, scope.tenantId),
          eq(fixedAssets.organizationId, scope.organizationId),
          eq(fixedAssets.id, id),
        ),
      )
      .for('update');
    if (!asset) throw notFound('Asset not found');
    return asset;
  }

  private async lockDisposal(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    notFoundError = true,
  ): Promise<DisposalRow> {
    const [disposal] = await tx
      .select()
      .from(assetDisposals)
      .where(
        and(
          eq(assetDisposals.tenantId, scope.tenantId),
          eq(assetDisposals.organizationId, scope.organizationId),
          eq(assetDisposals.id, id),
        ),
      )
      .for('update');
    if (!disposal) {
      if (!notFoundError) throw new Error('asset disposal not found');
      throw notFound('Asset disposal not found');
    }
    return disposal;
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    const run = async (tx: DbTransaction): Promise<T> => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx) }),
      );
      return done.response;
    };
    return withTx(this.db, scope, actor, run);
  }
}
