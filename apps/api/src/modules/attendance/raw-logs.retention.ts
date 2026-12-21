// Raw punch retention (P7 unit H17, section 8i): the one registered purge of the append-only attendance log. The
// handler counts the punches before the cut-off per batch for the audit trail, then deletes them through the SQL
// owner function, the only code the application role is allowed to delete this table with. The clock is the punch's
// own time until H22 adds period locks (section 15).
import { rawAttendanceLogs, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { lt, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { RetentionHandler } from '../people-retention/retention.ports';

/** The instant before which punches are due: the start of the Kathmandu day `cutOff`. */
export function rawPunchCutOff(cutOff: string): Date {
  return new Date(`${cutOff}T00:00:00+05:45`);
}

@Injectable()
export class RawPunchesRetentionHandler implements RetentionHandler {
  readonly key = 'attendance.raw_punches';
  readonly dataClass = 'raw_punches' as const;

  constructor(private readonly audit: AuditService) {}

  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const before = rawPunchCutOff(cutOff);
    const perBatch = await tx
      .select({
        batchId: rawAttendanceLogs.batchId,
        n: sql<number>`count(*)::int`,
      })
      .from(rawAttendanceLogs)
      .where(scoped(scope).where(rawAttendanceLogs, lt(rawAttendanceLogs.punchedAt, before)))
      .groupBy(rawAttendanceLogs.batchId);
    if (perBatch.length === 0) return 0;

    // The owner function checks the tenant and entity settings, then enables the purge flag the guard needs. It is
    // the only DELETE of this table in the codebase (section 8i step 3).
    const { rows } = await tx.execute<{ n: number }>(
      sql`SELECT app.purge_raw_attendance_logs(${scope.tenantId}::uuid, ${scope.organizationId}::uuid, ${before}::timestamptz) AS n`,
    );
    const purged = Number(rows[0]?.n ?? 0);

    // Counts and the cut-off only: a raw line can carry an employee's punch, so it is never copied here.
    for (const batch of perBatch) {
      await this.audit.record(tx, {
        action: 'attendance.raw.purged',
        entityType: 'attendance_import_batches',
        entityId: batch.batchId,
        meta: { count: batch.n, before: before.toISOString() },
      });
    }
    return purged;
  }
}
