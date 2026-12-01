// The project lock rule (P5-U3 P7, from 0224's lock order). Every transaction that writes a project's children
// (team, closure checklist, budgets, milestones, UAT rows ...) or makes an audited write about a project FIRST runs
// `SELECT ... FOR NO KEY UPDATE` on the project row, before its first child or audited write:
// - the project row is the parent lock the 0224 triggers take (projects_guard reads the checklist and the UAT
//   observations; the checklist and observation guards lock the project FOR NO KEY UPDATE), so taking it first
//   means no writer upgrades a lock it already holds in the other order;
// - the tenant audit-chain lock is then taken lazily, at the first audited write, so withTx runs with
//   `{ audit: 'lazy' }`: taking the audit lock first and the project second would invert the order the approvals
//   path cannot avoid (act holds the audit lock, then its subject locks the project).
// What still can deadlock (40P01) is retried: the whole transaction, at most PROJECT_TX_TRIES times.
import { projects, scoped } from '@bos/db';
import { NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { dbBusyKindOf } from '../../platform/db/busy';
import { type Db, type DbTransaction } from '../../platform/db/db.module';
import { withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { mapProjectDbError } from './pg-errors';

export type ProjectRow = typeof projects.$inferSelect;

/** How often withProjectTx runs a transaction that ended as a deadlock victim (40P01), the first try included. */
export const PROJECT_TX_TRIES = 3;

export const projectNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Project not found' });

/**
 * Locks the project FOR NO KEY UPDATE in the transaction's entity and returns the row; 404 when the entity has no
 * such project. Call it before the transaction's first child or audited write (see the file comment).
 */
export async function lockProject(
  tx: DbTransaction,
  scope: TxScope,
  projectId: string,
): Promise<ProjectRow> {
  const rows = await tx
    .select()
    .from(projects)
    .where(scoped(scope).where(projects, eq(projects.id, projectId)))
    .for('no key update');
  const row = rows[0];
  if (row === undefined) throw projectNotFound();
  return row;
}

/**
 * Runs `fn` in one transaction with the lazy audit lock (`fn` must call lockProject first), retries the whole
 * transaction on a deadlock (40P01) up to PROJECT_TX_TRIES times, and maps the projects constraints that also
 * fire at COMMIT (deferred checks) to their HTTP errors. Anything else is rethrown, so a third deadlock still reaches
 * the platform's db_busy answer.
 */
export async function withProjectTx<T>(
  db: Db,
  scope: TxScope,
  actor: Actor,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTx(db, scope, actor, fn, { audit: 'lazy' });
    } catch (error) {
      if (dbBusyKindOf(error) === 'deadlock' && attempt < PROJECT_TX_TRIES) continue;
      mapProjectDbError(error);
    }
  }
}
