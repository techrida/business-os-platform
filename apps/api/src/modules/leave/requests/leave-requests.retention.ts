import { documents, leaveRequests, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { RetentionHandler } from '../../people-retention/retention.ports';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';

@Injectable()
export class LeaveEvidenceRetentionHandler implements RetentionHandler {
  readonly key = 'leave.evidence';
  readonly dataClass = 'leave_evidence' as const;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documentsService: DocumentsService,
  ) {}
  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const due = await tx
      .select({ id: leaveRequests.id })
      .from(leaveRequests)
      .where(
        scoped(scope).where(
          leaveRequests,
          and(
            lt(leaveRequests.endDate, cutOff),
            inArray(leaveRequests.status, ['approved', 'rejected', 'cancelled']),
            isNull(leaveRequests.reasonPurgedAt),
          ),
        ),
      )
      .orderBy(asc(leaveRequests.id));
    if (!due.length) return 0;
    const ids = due.map((row) => row.id);
    const files = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(eq(documents.ownerType, 'leave_request'), inArray(documents.ownerId, ids)),
        ),
      );
    for (const file of files) await this.documentsService.purgeBytes(tx, scope, file.id);
    await tx
      .update(leaveRequests)
      .set({
        reason: null,
        reasonPurgedAt: new Date(),
        version: sql`${leaveRequests.version} + 1`,
        updatedAt: new Date(),
      })
      .where(scoped(scope).where(leaveRequests, inArray(leaveRequests.id, ids)));
    return due.length;
  }
}
