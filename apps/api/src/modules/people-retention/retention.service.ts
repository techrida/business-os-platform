// The retention runner (P7 unit H05): once a day per entity, one retention_runs row per data class. An empty period
// writes 'not_set' ("Retention not set") and purges nothing; a set period runs the class's registered handlers with
// the cut-off date. One ops.people_job_runs row per entity and day makes the day run once.
import {
  RETENTION_DATA_CLASSES,
  retentionSettingKey,
  type ListRetentionRunsQuery,
  type RetentionDataClass,
  type RetentionRunDto,
  type RetentionStatusDto,
} from '@bos/contracts';
import { peopleJobRuns, retentionRuns, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { asc, count, desc, eq } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { readSetting } from '../../platform/settings/settings.service';
import type { RetentionHandler } from './retention.ports';
import { retentionCutOff } from './retention.rules';

export type RetentionState =
  | { dataClass: RetentionDataClass; set: false }
  | { dataClass: RetentionDataClass; set: true; months: number };

type RetentionRunRow = typeof retentionRuns.$inferSelect;

function toRunDto(row: RetentionRunRow): RetentionRunDto {
  return {
    id: row.id,
    runDate: row.runDate,
    dataClass: row.dataClass,
    retentionMonths: row.retentionMonths,
    cutOff: row.cutOff,
    outcome: row.outcome,
    purgedCount: row.purgedCount,
    detail: row.detail,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class RetentionService {
  private readonly handlers = new Map<string, RetentionHandler>();

  constructor(private readonly audit: AuditService) {}

  /** Throws on a duplicate key, so a module registers its handler once, when it starts. */
  registerHandler(handler: RetentionHandler): void {
    if (this.handlers.has(handler.key))
      throw new Error(`retention handler already registered: ${handler.key}`);
    this.handlers.set(handler.key, handler);
  }

  handlersFor(dataClass: RetentionDataClass): readonly RetentionHandler[] {
    return [...this.handlers.values()]
      .filter((h) => h.dataClass === dataClass)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  async stateOf(
    tx: DbTransaction,
    scope: TxScope,
    dataClass: RetentionDataClass,
  ): Promise<RetentionState> {
    const { value } = await readSetting(tx, scope, retentionSettingKey(dataClass));
    if (value === null) return { dataClass, set: false };
    return { dataClass, set: true, months: value };
  }

  /** False is "Retention not set": H12 and H18 then refuse to collect the class's data (409 retention_not_set). */
  async isSet(tx: DbTransaction, scope: TxScope, dataClass: RetentionDataClass): Promise<boolean> {
    return (await this.stateOf(tx, scope, dataClass)).set;
  }

  /**
   * One entity's retention run for one Kathmandu day, once per day. A handler that throws rolls the whole run back
   * (run row included), so the next tick tries the day again; every handler must be safe to run twice.
   */
  async runFor(tx: DbTransaction, scope: TxScope, runDate: string): Promise<void> {
    const [run] = await tx
      .insert(peopleJobRuns)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        job: 'people.retention',
        runDate,
      })
      .onConflictDoNothing({
        target: [
          peopleJobRuns.tenantId,
          peopleJobRuns.organizationId,
          peopleJobRuns.job,
          peopleJobRuns.runDate,
        ],
      })
      .returning({ id: peopleJobRuns.id });
    if (run === undefined) return;

    const where = { tenantId: scope.tenantId, organizationId: scope.organizationId, runDate };
    const summary: Record<string, number> = {};
    for (const dataClass of RETENTION_DATA_CLASSES) {
      const state = await this.stateOf(tx, scope, dataClass);
      let row: RetentionRunRow | undefined;
      if (!state.set) {
        [row] = await tx
          .insert(retentionRuns)
          .values({
            ...where,
            dataClass,
            retentionMonths: null,
            cutOff: null,
            outcome: 'not_set',
            purgedCount: 0,
            detail: {},
          })
          .returning();
      } else {
        const cutOff = retentionCutOff(runDate, state.months);
        const detail: Record<string, number> = {};
        for (const h of this.handlersFor(dataClass))
          detail[h.key] = await h.purge(tx, scope, cutOff);
        const purged = Object.values(detail).reduce((sum, n) => sum + n, 0);
        [row] = await tx
          .insert(retentionRuns)
          .values({
            ...where,
            dataClass,
            retentionMonths: state.months,
            cutOff,
            outcome: purged > 0 ? 'purged' : 'nothing_due',
            purgedCount: purged,
            detail,
          })
          .returning();
      }
      if (row === undefined) throw new Error(`retention run row not written: ${dataClass}`);
      await this.audit.record(tx, {
        action: 'people.retention.run',
        entityType: 'retention_runs',
        entityId: row.id,
        meta: {
          dataClass,
          outcome: row.outcome,
          purgedCount: row.purgedCount,
          cutOff: row.cutOff,
        },
      });
      summary[dataClass] = row.purgedCount;
    }

    await tx
      .update(peopleJobRuns)
      .set({ finishedAt: new Date(), detail: summary })
      .where(scoped(scope).where(peopleJobRuns, eq(peopleJobRuns.id, run.id)));
  }

  async status(tx: DbTransaction, scope: TxScope): Promise<RetentionStatusDto> {
    const s = scoped(scope);
    const classes: RetentionStatusDto['classes'] = [];
    for (const dataClass of RETENTION_DATA_CLASSES) {
      const { value, version } = await readSetting(tx, scope, retentionSettingKey(dataClass));
      const [last] = await tx
        .select()
        .from(retentionRuns)
        .where(s.where(retentionRuns, eq(retentionRuns.dataClass, dataClass)))
        .orderBy(desc(retentionRuns.runDate))
        .limit(1);
      classes.push({ dataClass, months: value, version, lastRun: last ? toRunDto(last) : null });
    }
    return { classes };
  }

  async listRuns(
    tx: DbTransaction,
    scope: TxScope,
    query: ListRetentionRunsQuery,
  ): Promise<{ items: RetentionRunDto[]; total: number }> {
    const s = scoped(scope);
    const [counted] = await tx
      .select({ n: count() })
      .from(retentionRuns)
      .where(s.where(retentionRuns));
    const rows = await tx
      .select()
      .from(retentionRuns)
      .where(s.where(retentionRuns))
      .orderBy(desc(retentionRuns.runDate), asc(retentionRuns.dataClass))
      .limit(query.limit)
      .offset(query.offset);
    return { items: rows.map(toRunDto), total: counted?.n ?? 0 };
  }
}
