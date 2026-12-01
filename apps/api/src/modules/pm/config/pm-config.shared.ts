// What the four PM configuration services (states, labels, cycles, saved views) share: the read and write
// transaction shapes, the update bodies the contracts do not define, and the rule errors they all raise.
//
// Every configuration write runs under the project row lock (lockProject), and so does every work-item write. The
// rule checks below (a duplicate name, a state still in use, a stale version) are therefore plain reads under that
// lock instead of caught constraint errors: a 23505 or 23503 would already have aborted the transaction.
import {
  CreatePmCycleBodySchema,
  CreatePmLabelBodySchema,
  CreatePmSavedViewBodySchema,
  CreatePmStateBodySchema,
  P5ExpectedVersionSchema,
  p5Date,
  p5Id,
  type Permission,
  PmDisplayFiltersSchema,
  PmViewFiltersSchema,
  UpdatePmStateBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import {
  assertProjectEditable,
  assertProjectReach,
  loadProject,
  lockProject,
  type PmProject,
} from '../pm-access';
import { unprocessable } from '../pm-errors';
import { withPmTx } from '../pm-tx';
import type { PmCaller } from '../pm.caller';

/** The step between two appended rows' `sequence` or `sort_order`, as the seeded default states use. */
export const PM_CONFIG_SEQUENCE_STEP = 65535;

export interface PmConfigContext {
  tx: DbTransaction;
  scope: TxScope;
  project: PmProject;
  principal: Principal;
}

/**
 * A configuration write: the project row lock first (0224's lock order), then the read-only status, then reach for
 * `permission` (403 when out of reach). `fn` runs under the lock, so its own rule reads cannot race another writer.
 */
export function pmConfigWrite<T>(
  db: Db,
  caller: PmCaller,
  permission: Permission,
  projectId: string,
  fn: (ctx: PmConfigContext) => Promise<T>,
): Promise<T> {
  const { scope, actor } = caller.tx();
  const principal = caller.principal();
  return withPmTx(db, scope, actor, async (tx) => {
    const project = await lockProject(tx, scope, projectId);
    await assertProjectReach(tx, scope, principal, permission, project, { onDeny: 'forbidden' });
    assertProjectEditable(project);
    return fn({ tx, scope, project, principal });
  });
}

/** A configuration read: `pm.work_item.read` reach, 404 when out of reach so the project's existence does not leak. */
export function pmConfigRead<T>(
  db: Db,
  caller: PmCaller,
  projectId: string,
  fn: (ctx: PmConfigContext) => Promise<T>,
): Promise<T> {
  const { scope, actor } = caller.tx();
  const principal = caller.principal();
  return withTx(
    db,
    scope,
    actor,
    async (tx) => {
      const project = await loadProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'pm.work_item.read', project, {
        onDeny: 'not_found',
      });
      return fn({ tx, scope, project, principal });
    },
    READ_ONLY,
  );
}

/** The project-wide unique name of a state or label, refused before the insert so the answer is a 422, not a 500. */
export function duplicateName(what: string, name: string) {
  return unprocessable('name', 'duplicate_name', `A ${what} named "${name}" already exists.`);
}

export type CreatePmStateBody = z.infer<typeof CreatePmStateBodySchema>;
export type UpdatePmStateBody = z.infer<typeof UpdatePmStateBodySchema>;
export type CreatePmLabelBody = z.infer<typeof CreatePmLabelBodySchema>;
export type CreatePmCycleBody = z.infer<typeof CreatePmCycleBodySchema>;
export type CreatePmSavedViewBody = z.infer<typeof CreatePmSavedViewBodySchema>;

// The contracts define no update bodies for labels, cycles and saved views; these stay local until they do.

/** A label has no version in its DTO, so the client has nothing to send: the last write under the lock wins. */
export const UpdatePmLabelBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
  parentId: p5Id.nullable().optional(),
});
export type UpdatePmLabelBody = z.infer<typeof UpdatePmLabelBodySchema>;

/** Both dates in the body are compared here; one date against the stored other is checked by the service. */
export const UpdatePmCycleBodySchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    name: z.string().trim().min(1).max(200).optional(),
    startDate: p5Date.nullable().optional(),
    endDate: p5Date.nullable().optional(),
  })
  .refine((c) => c.startDate == null || c.endDate == null || c.startDate <= c.endDate, {
    path: ['endDate'],
    message: 'A cycle cannot end before it starts',
  });
export type UpdatePmCycleBody = z.infer<typeof UpdatePmCycleBodySchema>;

export const ArchivePmCycleBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});
export type ArchivePmCycleBody = z.infer<typeof ArchivePmCycleBodySchema>;

export const UpdatePmSavedViewBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  name: z.string().trim().min(1).max(200).optional(),
  filters: PmViewFiltersSchema.optional(),
  displayFilters: PmDisplayFiltersSchema.optional(),
  shared: z.boolean().optional(),
  isLocked: z.boolean().optional(),
});
export type UpdatePmSavedViewBody = z.infer<typeof UpdatePmSavedViewBodySchema>;
