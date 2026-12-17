import { scoped } from '@bos/db';
import { NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { invalidTransition, versionConflict } from './errors';

type VersionedTable = PgTable & {
  id: AnyPgColumn;
  tenantId: AnyPgColumn;
  organizationId: AnyPgColumn;
  version: AnyPgColumn;
};

export async function lockVersionedRow<TTable extends VersionedTable>(
  tx: DbTransaction,
  table: TTable,
  scope: TxScope,
  id: string,
  opts: {
    expectedVersion?: number | null;
    notFoundError: () => NotFoundException;
    conflictMessage?: string;
    requiredStatus?: { status: string; message: string };
  },
): Promise<TTable['$inferSelect']> {
  const pgTable: PgTable = table;
  const [row] = await tx
    .select()
    .from(pgTable)
    .where(scoped(scope).where(table, eq(table.id, id)))
    .for('update');
  if (!row) throw opts.notFoundError();
  const typed = row as TTable['$inferSelect'] & { version: number; status?: string };
  if (opts.requiredStatus !== undefined && typed.status !== opts.requiredStatus.status) {
    throw invalidTransition(opts.requiredStatus.message);
  }
  if (
    opts.expectedVersion !== undefined &&
    opts.expectedVersion !== null &&
    typed.version !== opts.expectedVersion
  ) {
    throw versionConflict(opts.conflictMessage);
  }
  return typed;
}
