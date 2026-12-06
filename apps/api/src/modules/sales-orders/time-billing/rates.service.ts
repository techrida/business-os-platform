// BillingRatesService (P7 C22): the agreed hourly rates of a project, per person or for anyone on it. A rate is never
// edited: it is ended (effective_to, end_reason) and a new one added, and two rates of one (project, person) never
// overlap. The route's @Can('project.billing_rates.manage') is the gate; this service checks nothing more about the
// caller. Every read and write runs in withTx: project_billing_rates has the tenant RLS rule (trap 5), which needs
// the tenant setting withTx makes. Adds lock the project row, so two adds for one project run one after the other;
// the EXCLUDE constraint is the backstop, mapped to the same 409.
import {
  AddBillingRateBodySchema,
  EndBillingRateBodySchema,
  type AddBillingRateBody,
  type BillingRateDto,
} from '@bos/contracts';
import { projectBillingRates, projectTeamMembers, projects, scoped } from '@bos/db';
import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { personNames } from '../../../platform/users/person-names';
import { parseOr400 } from '../../approvals/approvals.controller';
import { SalesOrdersCaller } from '../sales-orders.caller';
import {
  billingRateDbError,
  billingRateEnded,
  billingRateOverlap,
  endBeforeStart,
  notAProjectMember,
  notFound,
} from './time-billing.errors';

/** Injection token for a test clock. */
export const BILLING_RATES_CLOCK = Symbol('BILLING_RATES_CLOCK');

const AUDIT_ENTITY = 'project_billing_rates';

type RateRow = typeof projectBillingRates.$inferSelect;

function toDto(row: RateRow, names: ReadonlyMap<string, string>): BillingRateDto {
  return {
    id: row.id,
    userId: row.userId,
    personName: row.userId === null ? null : (names.get(row.userId) ?? 'Unnamed user'),
    roleLabel: row.roleLabel,
    currency: row.currency,
    hourlyRate: row.hourlyRate,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    endReason: row.endReason,
    version: row.version,
  };
}

async function namesOf(
  tx: DbTransaction,
  scope: TxScope,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const names = await personNames(tx, scope.tenantId, ids);
  return new Map(names.map((n) => [n.userId, n.name]));
}

async function projectOf(tx: DbTransaction, scope: TxScope, projectId: string) {
  const [project] = await tx
    .select({ id: projects.id, projectManagerUserId: projects.projectManagerUserId })
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)));
  if (project === undefined) throw notFound('Project');
  return project;
}

@Injectable()
export class BillingRatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: SalesOrdersCaller,
    @Optional()
    @Inject(BILLING_RATES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The project's rates, newest start first. 404 for a project outside the acting entity. */
  list(projectId: string): Promise<BillingRateDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await projectOf(tx, scope, projectId);
        const rows = await tx
          .select()
          .from(projectBillingRates)
          .where(
            scoped(scope).where(projectBillingRates, eq(projectBillingRates.projectId, projectId)),
          )
          .orderBy(desc(projectBillingRates.effectiveFrom), asc(projectBillingRates.id));
        const names = await namesOf(
          tx,
          scope,
          rows.map((r) => r.userId),
        );
        return rows.map((row) => toDto(row, names));
      },
      READ_ONLY,
    );
  }

  /**
   * A new open-ended rate from `effectiveFrom`. 400 for a person who is neither on the team nor the project manager;
   * 409 when a rate of the same person (or of anyone, for `userId` null) reaches that date or later.
   */
  async add(projectId: string, rawBody: unknown, idempotencyKey: string): Promise<BillingRateDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        // The scoped lookup comes first: another entity's id is 404 whatever the body says. The key then guards the
        // parsed command, as every other idempotent write does.
        await projectOf(tx, scope, projectId);
        const body = parseOr400(AddBillingRateBodySchema, rawBody);
        const done = await withIdempotency(
          tx,
          { command: 'project.billing_rate.add', key: idempotencyKey, body: { projectId, body } },
          async () => ({
            status: 201,
            response: await this.addInTx(tx, scope, principal.userId, projectId, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      throw billingRateDbError(error) ?? error;
    }
  }

  private async addInTx(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    projectId: string,
    body: AddBillingRateBody,
  ): Promise<BillingRateDto> {
    const project = await projectOf(tx, scope, projectId);
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.id, projectId)))
      .for('update');
    if (body.userId !== null && body.userId !== project.projectManagerUserId) {
      const [member] = await tx
        .select({ userId: projectTeamMembers.userId })
        .from(projectTeamMembers)
        .where(
          scoped(scope).where(
            projectTeamMembers,
            and(
              eq(projectTeamMembers.projectId, projectId),
              eq(projectTeamMembers.userId, body.userId),
            ),
          ),
        )
        .limit(1);
      if (member === undefined) throw notAProjectMember();
    }
    const samePerson = await tx
      .select({ effectiveTo: projectBillingRates.effectiveTo })
      .from(projectBillingRates)
      .where(
        scoped(scope).where(
          projectBillingRates,
          and(
            eq(projectBillingRates.projectId, projectId),
            body.userId === null
              ? isNull(projectBillingRates.userId)
              : eq(projectBillingRates.userId, body.userId),
          ),
        ),
      );
    // The new rate is open-ended, so it overlaps every rate whose range reaches its start or later.
    if (samePerson.some((r) => r.effectiveTo === null || r.effectiveTo >= body.effectiveFrom)) {
      throw billingRateOverlap();
    }
    const now = this.clock();
    const [row] = await tx
      .insert(projectBillingRates)
      .values({
        ...scope,
        projectId,
        userId: body.userId,
        roleLabel: body.roleLabel,
        currency: body.currency,
        hourlyRate: body.hourlyRate,
        effectiveFrom: body.effectiveFrom,
        effectiveTo: null,
        endReason: null,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await this.audit.record(tx, {
      action: 'project_billing_rate.added',
      entityType: AUDIT_ENTITY,
      entityId: row!.id,
      after: {
        projectId,
        userId: body.userId,
        currency: body.currency,
        effectiveFrom: body.effectiveFrom,
      },
    });
    return toDto(row!, await namesOf(tx, scope, [row!.userId]));
  }

  /**
   * Ends an open rate on `effectiveTo` (inclusive). 404 outside the project or entity; 409 when stale or already
   * ended; 400 when the end date is before the rate starts.
   */
  async end(
    projectId: string,
    rateId: string,
    rawBody: unknown,
    idempotencyKey: string,
  ): Promise<BillingRateDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      // The scoped lookups come first: a rate of another project or entity is 404 whatever the body says.
      const rateOfProject = and(
        eq(projectBillingRates.id, rateId),
        eq(projectBillingRates.projectId, projectId),
      );
      await projectOf(tx, scope, projectId);
      const [exists] = await tx
        .select({ id: projectBillingRates.id })
        .from(projectBillingRates)
        .where(scoped(scope).where(projectBillingRates, rateOfProject));
      if (exists === undefined) throw notFound('Billing rate');
      const body = parseOr400(EndBillingRateBodySchema, rawBody);
      const done = await withIdempotency(
        tx,
        {
          command: 'project.billing_rate.end',
          key: idempotencyKey,
          body: { projectId, rateId, body },
        },
        async () => {
          const [row] = await tx
            .select()
            .from(projectBillingRates)
            .where(scoped(scope).where(projectBillingRates, rateOfProject))
            .for('update');
          if (row === undefined) throw notFound('Billing rate');
          if (row.version !== body.expectedVersion) {
            throw new ConflictException({
              code: 'conflict',
              message: 'This record was changed by someone else; reload it and try again',
            });
          }
          if (row.effectiveTo !== null) throw billingRateEnded();
          if (body.effectiveTo < row.effectiveFrom) throw endBeforeStart();
          const ended = await updateVersioned(tx, projectBillingRates, rateId, row.version, {
            effectiveTo: body.effectiveTo,
            endReason: body.endReason,
            updatedAt: this.clock(),
          });
          await this.audit.record(tx, {
            action: 'project_billing_rate.ended',
            entityType: AUDIT_ENTITY,
            entityId: rateId,
            before: { effectiveTo: null },
            after: { effectiveTo: body.effectiveTo, endReason: body.endReason },
          });
          return { status: 200, response: toDto(ended, await namesOf(tx, scope, [ended.userId])) };
        },
      );
      return done.response;
    });
  }
}
