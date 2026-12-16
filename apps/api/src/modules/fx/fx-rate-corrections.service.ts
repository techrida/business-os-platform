import type {
  CorrectFxRateBody,
  FxRateCorrectionDto,
  FxRateCorrectionListQuery,
  Permission,
} from '@bos/contracts';
import { fxRateCorrections, fxRates, scoped, users } from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { ApprovalsService } from '../approvals/requests.service';
import { FX_RATE_CORRECTION_DOCUMENT_TYPE } from './fx-rules';
import { FxCaller } from './fx.caller';
import { FxError } from './fx.errors';

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });
const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
const invalid = (message: string) => new ConflictException({ code: 'invalid_transition', message });
const noApprover = (reason: string) =>
  new UnprocessableEntityException({
    code: 'NO_ELIGIBLE_APPROVER',
    message: `This correction cannot be submitted: ${reason}`,
  });

class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

function isConstraint(error: unknown, constraint: string): boolean {
  const e = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; constraint?: unknown };
  };
  return (
    (e?.code === '23505' && e.constraint === constraint) ||
    (e?.cause?.code === '23505' && e.cause.constraint === constraint)
  );
}

@Injectable()
export class FxRateCorrectionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: FxCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
  ) {}

  private assertAny(actions: readonly Permission[]): { scope: TxScope; actor: Actor } {
    const { scope, actor, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') throw forbidden('no_permission');
    if (principal.status !== 'active') throw forbidden('inactive_user');
    const decisions = actions.map((action) => can(principal, action));
    if (!decisions.some((decision) => decision.allowed)) {
      throw forbidden(
        decisions.some((decision) => !decision.allowed && decision.reason === 'inactive_user')
          ? 'inactive_user'
          : 'no_permission',
      );
    }
    return { scope, actor };
  }

  request(fxRateId: string, body: CorrectFxRateBody, key: string): Promise<FxRateCorrectionDto> {
    return this.command(
      'fx_rate_correction.request',
      key,
      fxRateId,
      body,
      202,
      async (tx, scope, actor) => {
        const [rate] = await tx
          .select()
          .from(fxRates)
          .where(and(eq(fxRates.tenantId, scope.tenantId), eq(fxRates.id, fxRateId)))
          .for('update');
        if (!rate) throw notFound('Exchange rate');
        if (rate.supersededAt !== null) {
          throw new FxError('FX_RATE_SUPERSEDED', 'A newer rate already replaces this one');
        }
        if (new Dec(body.newRateNpr).eq(rate.rateNpr)) {
          throw new BadRequestException({
            code: 'bad_request',
            message: 'The new rate is the same as the saved rate',
          });
        }
        const [waiting] = await tx
          .select({ id: fxRateCorrections.id })
          .from(fxRateCorrections)
          .where(
            and(
              eq(fxRateCorrections.tenantId, scope.tenantId),
              eq(fxRateCorrections.fxRateId, fxRateId),
              eq(fxRateCorrections.status, 'pending_approval'),
            ),
          )
          .limit(1);
        if (waiting)
          throw new FxError(
            'FX_CORRECTION_PENDING',
            'A correction of this rate is already waiting for approval',
          );

        const [correction] = await tx
          .insert(fxRateCorrections)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            fxRateId,
            newRateNpr: body.newRateNpr,
            reason: body.reason,
            status: 'pending_approval',
            requestedBy: actor.id,
          })
          .returning();
        if (!correction) throw new Error('FX correction insert returned no row');

        const oldRateNpr = new Dec(rate.rateNpr).toFixed();
        const approval = await this.approvals.submit(tx, {
          documentType: FX_RATE_CORRECTION_DOCUMENT_TYPE,
          documentId: correction.id,
          documentNumber: `${rate.currency} ${rate.rateDate}`,
          title: `Exchange rate correction ${rate.currency} ${rate.rateDate}`,
          snapshot: {
            currency: rate.currency,
            rateDate: rate.rateDate,
            oldRateNpr,
            newRateNpr: body.newRateNpr,
            reason: body.reason,
          },
          facts: { currency: rate.currency },
          requesterUserId: actor.id,
          submittedByUserId: actor.id,
          sodUserIds: [actor.id],
        });
        if (approval.status === 'blocked') throw new NoEligibleApprover('No eligible approver');

        await tx
          .update(fxRateCorrections)
          .set({ approvalRequestId: approval.requestId, updatedAt: new Date() })
          .where(
            and(
              eq(fxRateCorrections.tenantId, scope.tenantId),
              eq(fxRateCorrections.id, correction.id),
            ),
          );
        await this.audit.record(tx, {
          action: 'fx.rate_correction.requested',
          entityType: 'fx_rate_correction',
          entityId: correction.id,
          meta: {
            fxRateId,
            currency: rate.currency,
            rateDate: rate.rateDate,
            oldRateNpr,
            newRateNpr: body.newRateNpr,
          },
        });
        return this.dto(tx, scope, correction.id);
      },
    );
  }

  async list(
    query: FxRateCorrectionListQuery,
  ): Promise<{ items: FxRateCorrectionDto[]; total: number }> {
    const { scope, actor } = this.assertAny(['settings.fx_rate.write', 'fx.revalue']);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where = scoped(scope).where(
          fxRateCorrections,
          query.status === undefined ? undefined : eq(fxRateCorrections.status, query.status),
        );
        const rows = await tx
          .select({ id: fxRateCorrections.id })
          .from(fxRateCorrections)
          .where(where)
          .orderBy(desc(fxRateCorrections.createdAt), desc(fxRateCorrections.id))
          .limit(query.limit)
          .offset(query.offset);
        const [count] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(fxRateCorrections)
          .where(where);
        const items = await Promise.all(rows.map((row) => this.dto(tx, scope, row.id)));
        return { items, total: count?.total ?? 0 };
      },
      READ_ONLY,
    );
  }

  async decide(
    tx: DbTransaction,
    correctionId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const scope = ctx.scope;
    const [correction] = await tx
      .select()
      .from(fxRateCorrections)
      .where(scoped(scope).where(fxRateCorrections, eq(fxRateCorrections.id, correctionId)))
      .for('update');
    if (!correction) throw new Error('fx rate correction not found');
    if (correction.status === 'applied' && outcome === 'approved') return;
    if (correction.status !== 'pending_approval')
      throw invalid('The correction is not waiting for a decision');

    if (outcome !== 'approved') {
      await tx
        .update(fxRateCorrections)
        .set({
          status: 'rejected',
          version: sql`${fxRateCorrections.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(fxRateCorrections, eq(fxRateCorrections.id, correctionId)));
      await this.audit.record(tx, {
        action: 'fx.rate_correction.rejected',
        entityType: 'fx_rate_correction',
        entityId: correctionId,
        meta: { outcome },
      });
      return;
    }

    const [oldRate] = await tx
      .select()
      .from(fxRates)
      .where(and(eq(fxRates.tenantId, scope.tenantId), eq(fxRates.id, correction.fxRateId)))
      .for('update');
    if (!oldRate) throw notFound('Exchange rate');
    if (oldRate.supersededAt !== null) {
      throw new FxError('FX_RATE_SUPERSEDED', 'A newer rate already replaces this one');
    }
    const now = new Date();
    await tx
      .update(fxRates)
      .set({ supersededAt: now })
      .where(and(eq(fxRates.tenantId, scope.tenantId), eq(fxRates.id, oldRate.id)));
    const [newRate] = await tx
      .insert(fxRates)
      .values({
        tenantId: scope.tenantId,
        currency: oldRate.currency,
        rateNpr: correction.newRateNpr,
        source: oldRate.source,
        rateDate: oldRate.rateDate,
        enteredBy: correction.requestedBy,
        revision: oldRate.revision + 1,
      })
      .returning({ id: fxRates.id });
    if (!newRate) throw new Error('FX rate correction insert returned no row');
    await tx
      .update(fxRateCorrections)
      .set({
        status: 'applied',
        appliedAt: now,
        version: sql`${fxRateCorrections.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(fxRateCorrections, eq(fxRateCorrections.id, correctionId)));
    await this.audit.record(tx, {
      action: 'fx.rate_correction.applied',
      entityType: 'fx_rate_correction',
      entityId: correctionId,
      meta: { fxRateId: oldRate.id, newFxRateId: newRate.id, revision: oldRate.revision + 1 },
    });
  }

  private async dto(tx: DbTransaction, scope: TxScope, id: string): Promise<FxRateCorrectionDto> {
    const [row] = await tx
      .select({
        correction: fxRateCorrections,
        currency: fxRates.currency,
        rateDate: fxRates.rateDate,
        oldRateNpr: fxRates.rateNpr,
        requestedByName: sql<string>`coalesce(${users.displayName}, ${users.email}, 'Unknown user')`,
      })
      .from(fxRateCorrections)
      .innerJoin(
        fxRates,
        and(
          eq(fxRates.tenantId, fxRateCorrections.tenantId),
          eq(fxRates.id, fxRateCorrections.fxRateId),
        ),
      )
      .leftJoin(
        users,
        and(
          eq(users.tenantId, fxRateCorrections.tenantId),
          eq(users.id, fxRateCorrections.requestedBy),
        ),
      )
      .where(scoped(scope).where(fxRateCorrections, eq(fxRateCorrections.id, id)));
    if (!row) throw notFound('FX rate correction');
    const correction = row.correction;
    return {
      id: correction.id,
      fxRateId: correction.fxRateId,
      newRateNpr: new Dec(correction.newRateNpr).toFixed(),
      reason: correction.reason,
      status: correction.status,
      approvalRequestId: correction.approvalRequestId,
      requestedBy: correction.requestedBy,
      appliedAt: correction.appliedAt?.toISOString() ?? null,
      version: correction.version,
      createdAt: correction.createdAt.toISOString(),
      updatedAt: correction.updatedAt.toISOString(),
      currency: row.currency,
      rateDate: row.rateDate,
      oldRateNpr: new Dec(row.oldRateNpr).toFixed(),
      requestedByName: row.requestedByName,
    };
  }

  private command<T>(
    command: string,
    key: string,
    id: string,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.assertAny(['settings.fx_rate.write']);
    const run = async (tx: DbTransaction): Promise<T> => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    };
    return withTx(this.db, scope, actor, run).catch((error: unknown) => {
      if (error instanceof NoEligibleApprover) throw noApprover(error.reason);
      if (isConstraint(error, 'fx_rate_corrections_tenant_rate_pending_unique')) {
        throw new FxError(
          'FX_CORRECTION_PENDING',
          'A correction of this rate is already waiting for approval',
        );
      }
      throw error;
    });
  }
}
