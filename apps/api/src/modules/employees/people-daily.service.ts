// The people.daily step registry (P7 unit H02): People units register the steps the daily job runs for each entity.
// One ops.people_job_runs row per (tenant, entity, job, day) makes a day run once; a failing step rolls the run row
// back so the next hourly tick tries the day again.
import { peopleJobRuns } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export interface PeopleDailyStep {
  key: string;
  order: number;
  run(tx: DbTransaction, scope: TxScope, day: string): Promise<number>;
}

@Injectable()
export class PeopleDailyService {
  private readonly steps = new Map<string, PeopleDailyStep>();

  /** Throws on a duplicate key, so a module registers its steps once, when it starts. */
  registerStep(step: PeopleDailyStep): void {
    if (this.steps.has(step.key))
      throw new Error(`people.daily step already registered: ${step.key}`);
    this.steps.set(step.key, step);
  }

  /** Runs every step in order for one entity and Kathmandu day, once per day. */
  async runFor(tx: DbTransaction, scope: TxScope, day: string): Promise<void> {
    const runs = peopleJobRuns;
    const [run] = await tx
      .insert(runs)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        job: 'people.daily',
        runDate: day,
      })
      .onConflictDoNothing({ target: [runs.tenantId, runs.organizationId, runs.job, runs.runDate] })
      .returning({ id: runs.id });
    if (run === undefined) return;

    const ordered = [...this.steps.values()].sort(
      (a, b) => a.order - b.order || a.key.localeCompare(b.key),
    );
    const detail: Record<string, number> = {};
    for (const step of ordered) detail[step.key] = await step.run(tx, scope, day);

    await tx
      .update(runs)
      .set({ finishedAt: new Date(), detail })
      .where(
        and(
          eq(runs.tenantId, scope.tenantId),
          eq(runs.organizationId, scope.organizationId),
          eq(runs.id, run.id),
        ),
      );
  }
}
