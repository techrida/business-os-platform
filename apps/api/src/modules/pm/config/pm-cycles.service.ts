// A project's cycles (time-boxed sprints). Rules:
// - The creator owns the cycle (`owned_by`); edits and archive carry expectedVersion (409 when stale).
// - Archive is the normal way out: it hides the cycle from the list and freezes it, and its work-item membership
//   stays as history. DELETE is for a cycle created by mistake: refused (422) while any work item is in it, so a
//   delete never silently drops membership.
// - An archived cycle is not edited or archived again (422 `cycle_archived`).
// - Dates: the stored start and end are merged with the body before the order check, so a PATCH of one date alone
//   cannot slip past pm_cycles_dates_check as a 500.
import type { PmCycleDto } from '@bos/contracts';
import { pmCycles, pmCycleWorkItems, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { notFound, staleVersion, unprocessable } from '../pm-errors';
import { PmCaller } from '../pm.caller';
import {
  type ArchivePmCycleBody,
  type CreatePmCycleBody,
  pmConfigRead,
  pmConfigWrite,
  type UpdatePmCycleBody,
} from './pm-config.shared';

const CYCLE_COLUMNS = {
  id: pmCycles.id,
  projectId: pmCycles.projectId,
  name: pmCycles.name,
  startDate: pmCycles.startDate,
  endDate: pmCycles.endDate,
  version: pmCycles.version,
};

@Injectable()
export class PmCyclesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  /** Live cycles only: the DTO has no archive marker, so an archived cycle would be indistinguishable here. */
  list(projectId: string): Promise<PmCycleDto[]> {
    return pmConfigRead(this.db, this.caller, projectId, ({ tx, scope }) =>
      tx
        .select(CYCLE_COLUMNS)
        .from(pmCycles)
        .where(
          scoped(scope).where(
            pmCycles,
            and(eq(pmCycles.projectId, projectId), isNull(pmCycles.archivedAt)),
          ),
        )
        .orderBy(sql`${pmCycles.startDate} ASC NULLS LAST`, asc(pmCycles.createdAt)),
    );
  }

  create(projectId: string, body: CreatePmCycleBody): Promise<PmCycleDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.cycle.write',
      projectId,
      async ({ tx, scope, principal }) => {
        const [row] = await tx
          .insert(pmCycles)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            projectId,
            name: body.name,
            startDate: body.startDate ?? null,
            endDate: body.endDate ?? null,
            ownedBy: principal.userId,
          })
          .returning(CYCLE_COLUMNS);
        return row as PmCycleDto;
      },
    );
  }

  update(projectId: string, cycleId: string, body: UpdatePmCycleBody): Promise<PmCycleDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.cycle.write',
      projectId,
      async ({ tx, scope }) => {
        const cycle = await this.findLiveCycle(tx, scope, projectId, cycleId, body.expectedVersion);
        const startDate = body.startDate !== undefined ? body.startDate : cycle.startDate;
        const endDate = body.endDate !== undefined ? body.endDate : cycle.endDate;
        if (startDate !== null && endDate !== null && startDate > endDate) {
          throw unprocessable(
            'endDate',
            'cycle_dates_out_of_order',
            'A cycle cannot end before it starts.',
          );
        }
        const [row] = await tx
          .update(pmCycles)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            startDate,
            endDate,
            version: sql`${pmCycles.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(scoped(scope).where(pmCycles, eq(pmCycles.id, cycleId)))
          .returning(CYCLE_COLUMNS);
        return row as PmCycleDto;
      },
    );
  }

  archive(projectId: string, cycleId: string, body: ArchivePmCycleBody): Promise<PmCycleDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.cycle.write',
      projectId,
      async ({ tx, scope }) => {
        await this.findLiveCycle(tx, scope, projectId, cycleId, body.expectedVersion);
        const [row] = await tx
          .update(pmCycles)
          .set({
            archivedAt: sql`now()`,
            version: sql`${pmCycles.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(scoped(scope).where(pmCycles, eq(pmCycles.id, cycleId)))
          .returning(CYCLE_COLUMNS);
        return row as PmCycleDto;
      },
    );
  }

  remove(projectId: string, cycleId: string): Promise<void> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.cycle.write',
      projectId,
      async ({ tx, scope }) => {
        await this.findCycle(tx, scope, projectId, cycleId);
        const members = await tx
          .select({ id: pmCycleWorkItems.id })
          .from(pmCycleWorkItems)
          .where(
            scoped(scope).where(
              pmCycleWorkItems,
              and(eq(pmCycleWorkItems.projectId, projectId), eq(pmCycleWorkItems.cycleId, cycleId)),
            ),
          )
          .limit(1);
        if (members.length > 0) {
          throw unprocessable(
            'cycleId',
            'cycle_has_work_items',
            'Work items are still in this cycle. Archive it instead, or move them out first.',
          );
        }
        await tx.delete(pmCycles).where(scoped(scope).where(pmCycles, eq(pmCycles.id, cycleId)));
      },
    );
  }

  private async findCycle(tx: DbTransaction, scope: TxScope, projectId: string, cycleId: string) {
    const [row] = await tx
      .select({ ...CYCLE_COLUMNS, archivedAt: pmCycles.archivedAt })
      .from(pmCycles)
      .where(
        scoped(scope).where(
          pmCycles,
          and(eq(pmCycles.projectId, projectId), eq(pmCycles.id, cycleId)),
        ),
      );
    if (row === undefined) throw notFound('Cycle');
    return row;
  }

  /** 404, then 409 on a stale version (the client must reload first), then 422 when archived. */
  private async findLiveCycle(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    cycleId: string,
    expectedVersion: number,
  ) {
    const cycle = await this.findCycle(tx, scope, projectId, cycleId);
    if (cycle.version !== expectedVersion) throw staleVersion('cycle');
    if (cycle.archivedAt !== null) {
      throw unprocessable('cycleId', 'cycle_archived', 'This cycle is archived.');
    }
    return cycle;
  }
}
