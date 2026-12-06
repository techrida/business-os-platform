// Who changed the content of a draft (US-129, unit C10). A lane that wants "editors cannot approve" calls note()
// on every save that changed a material field, and adds userIds() to the approval's sodUserIds at submit.
// Both run only on the caller's transaction: note() needs a writing withTx (the audit trigger and audit.record()
// raise outside one); userIds() also works inside a READ_ONLY one.
import { recordEditors } from '@bos/db';
import { and, eq, sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

export type RecordEditorSubjectType = 'quotation_version' | 'contract_version';

export const RecordEditors: {
  note(
    tx: DbTransaction,
    scope: TxScope,
    subjectType: RecordEditorSubjectType,
    subjectId: string,
    userId: string,
  ): Promise<void>;
  userIds(
    tx: DbTransaction,
    scope: TxScope,
    subjectType: RecordEditorSubjectType,
    subjectId: string,
  ): Promise<string[]>;
} = {
  async note(tx, scope, subjectType, subjectId, userId) {
    const now = new Date();
    const [row] = await tx
      .insert(recordEditors)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        subjectType,
        subjectId,
        userId,
        firstEditAt: now,
        lastEditAt: now,
      })
      .onConflictDoUpdate({
        target: [
          recordEditors.tenantId,
          recordEditors.organizationId,
          recordEditors.subjectType,
          recordEditors.subjectId,
          recordEditors.userId,
        ],
        // GREATEST keeps last_edit_at >= first_edit_at even when this server's clock is behind the one that
        // noted the first edit; otherwise the CHECK would roll back the whole draft save.
        set: {
          lastEditAt: sql`GREATEST(${recordEditors.lastEditAt}, excluded.last_edit_at)`,
          editCount: sql`${recordEditors.editCount} + 1`,
          updatedAt: now,
        },
      })
      .returning({ id: recordEditors.id, editCount: recordEditors.editCount });
    // Only a person's first edit of the version is a business event; repeats move the ignored columns only.
    if (row!.editCount === 1) {
      await tx.execute(
        sql`SELECT audit.record(${'record_editor.recorded'}, ${'record_editors'}, ${row!.id},
          NULL::jsonb, ${JSON.stringify({ subjectType, subjectId, userId })}::jsonb, NULL::jsonb)`,
      );
    }
  },

  async userIds(tx, scope, subjectType, subjectId) {
    const rows = await tx
      .select({ userId: recordEditors.userId })
      .from(recordEditors)
      .where(
        and(
          eq(recordEditors.tenantId, scope.tenantId),
          eq(recordEditors.organizationId, scope.organizationId),
          eq(recordEditors.subjectType, subjectType),
          eq(recordEditors.subjectId, subjectId),
        ),
      );
    return rows.map((r) => r.userId);
  },
};
