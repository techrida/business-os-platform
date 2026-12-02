// A project's labels, nested by `parentId`. Rules:
// - A parent is a label of the same project (the composite FK would refuse another one with a 500; this answers 422).
// - No label may become its own ancestor: a cycle would make every tree walk of the client loop.
// - A label with child labels is not deleted (the children would be orphaned or silently deleted); its own
//   work-item links go with it, in the same transaction, under the project lock, and each of those items takes a
//   new version.
import type { PmLabelDto } from '@bos/contracts';
import { pmLabels, pmWorkItemLabels, pmWorkItems, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { notFound, unprocessable } from '../pm-errors';
import { PmCaller } from '../pm.caller';
import {
  type CreatePmLabelBody,
  duplicateName,
  PM_CONFIG_SEQUENCE_STEP,
  pmConfigRead,
  pmConfigWrite,
  type UpdatePmLabelBody,
} from './pm-config.shared';

const LABEL_COLUMNS = {
  id: pmLabels.id,
  projectId: pmLabels.projectId,
  name: pmLabels.name,
  color: pmLabels.color,
  parentId: pmLabels.parentId,
};

@Injectable()
export class PmLabelsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  list(projectId: string): Promise<PmLabelDto[]> {
    return pmConfigRead(this.db, this.caller, projectId, ({ tx, scope }) =>
      tx
        .select(LABEL_COLUMNS)
        .from(pmLabels)
        .where(scoped(scope).where(pmLabels, eq(pmLabels.projectId, projectId)))
        .orderBy(asc(pmLabels.sortOrder), asc(pmLabels.name)),
    );
  }

  create(projectId: string, body: CreatePmLabelBody): Promise<PmLabelDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.label.write',
      projectId,
      async ({ tx, scope }) => {
        await this.assertNameFree(tx, scope, projectId, body.name);
        const parentId = body.parentId ?? null;
        if (parentId !== null) await this.findLabel(tx, scope, projectId, parentId, 'parent');
        const [last] = await tx
          .select({ max: sql<number | null>`max(${pmLabels.sortOrder})` })
          .from(pmLabels)
          .where(scoped(scope).where(pmLabels, eq(pmLabels.projectId, projectId)));
        const [row] = await tx
          .insert(pmLabels)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            projectId,
            name: body.name,
            color: body.color,
            parentId,
            sortOrder: (last?.max ?? 0) + PM_CONFIG_SEQUENCE_STEP,
          })
          .returning(LABEL_COLUMNS);
        return row as PmLabelDto;
      },
    );
  }

  update(projectId: string, labelId: string, body: UpdatePmLabelBody): Promise<PmLabelDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.label.write',
      projectId,
      async ({ tx, scope }) => {
        const label = await this.findLabel(tx, scope, projectId, labelId, 'self');
        if (body.name !== undefined && body.name !== label.name) {
          await this.assertNameFree(tx, scope, projectId, body.name, labelId);
        }
        if (body.parentId !== undefined && body.parentId !== null) {
          const parent = await this.findLabel(tx, scope, projectId, body.parentId, 'parent');
          // The ids as stored, not as sent: Postgres matches a uuid in any letter case, the walk's string compare
          // does not, so an upper-case id from the request would walk past the label it names.
          await this.assertNoCycle(tx, scope, projectId, label.id, parent.id);
        }
        const [row] = await tx
          .update(pmLabels)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.color !== undefined ? { color: body.color } : {}),
            ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
            version: sql`${pmLabels.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(scoped(scope).where(pmLabels, eq(pmLabels.id, labelId)))
          .returning(LABEL_COLUMNS);
        return row as PmLabelDto;
      },
    );
  }

  remove(projectId: string, labelId: string): Promise<void> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.label.write',
      projectId,
      async ({ tx, scope }) => {
        const label = await this.findLabel(tx, scope, projectId, labelId, 'self');
        const children = await tx
          .select({ id: pmLabels.id })
          .from(pmLabels)
          .where(
            scoped(scope).where(
              pmLabels,
              and(eq(pmLabels.projectId, projectId), eq(pmLabels.parentId, labelId)),
            ),
          )
          .limit(1);
        if (children.length > 0) {
          throw unprocessable(
            'labelId',
            'label_has_children',
            'This label has child labels. Move or delete them first.',
          );
        }
        // Losing a label is a change to each item's labelIds, so each takes version + 1 like any item write: a client
        // holding the old item gets a 409 instead of writing the label back. The project lock (pmConfigWrite) keeps
        // item writers out until this commits.
        await tx
          .update(pmWorkItems)
          .set({ version: sql`${pmWorkItems.version} + 1`, updatedAt: sql`now()` })
          .where(
            scoped(scope).where(
              pmWorkItems,
              and(
                eq(pmWorkItems.projectId, projectId),
                inArray(
                  pmWorkItems.id,
                  tx
                    .select({ id: pmWorkItemLabels.workItemId })
                    .from(pmWorkItemLabels)
                    .where(
                      scoped(scope).where(
                        pmWorkItemLabels,
                        and(
                          eq(pmWorkItemLabels.projectId, projectId),
                          eq(pmWorkItemLabels.labelId, label.id),
                        ),
                      ),
                    ),
                ),
              ),
            ),
          );
        await tx
          .delete(pmWorkItemLabels)
          .where(
            scoped(scope).where(
              pmWorkItemLabels,
              and(eq(pmWorkItemLabels.projectId, projectId), eq(pmWorkItemLabels.labelId, labelId)),
            ),
          );
        await tx.delete(pmLabels).where(scoped(scope).where(pmLabels, eq(pmLabels.id, labelId)));
      },
    );
  }

  /**
   * `self`: the label the route names (404 when absent). `parent`: a label the body names (422 on `parentId`), since
   * the request itself was well aimed.
   */
  private async findLabel(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    labelId: string,
    role: 'self' | 'parent',
  ): Promise<PmLabelDto> {
    const [row] = await tx
      .select(LABEL_COLUMNS)
      .from(pmLabels)
      .where(
        scoped(scope).where(
          pmLabels,
          and(eq(pmLabels.projectId, projectId), eq(pmLabels.id, labelId)),
        ),
      );
    if (row !== undefined) return row;
    if (role === 'self') throw notFound('Label');
    throw unprocessable(
      'parentId',
      'parent_not_found',
      'The parent label is not a label of this project.',
    );
  }

  /** Walks up from the new parent; reaching the label itself means the move would close a loop. */
  private async assertNoCycle(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    labelId: string,
    newParentId: string,
  ): Promise<void> {
    const rows = await tx
      .select({ id: pmLabels.id, parentId: pmLabels.parentId })
      .from(pmLabels)
      .where(scoped(scope).where(pmLabels, eq(pmLabels.projectId, projectId)));
    const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
    const seen = new Set<string>();
    for (let at: string | null = newParentId; at !== null; at = parentOf.get(at) ?? null) {
      if (at === labelId || seen.has(at)) {
        throw unprocessable(
          'parentId',
          'label_parent_cycle',
          'A label cannot be nested under itself or one of its own children.',
        );
      }
      seen.add(at);
    }
  }

  private async assertNameFree(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const clash = await tx
      .select({ id: pmLabels.id })
      .from(pmLabels)
      .where(
        scoped(scope).where(
          pmLabels,
          and(
            eq(pmLabels.projectId, projectId),
            sql`lower(btrim(${pmLabels.name})) = ${name.trim().toLowerCase()}`,
            ...(exceptId !== undefined ? [ne(pmLabels.id, exceptId)] : []),
          ),
        ),
      )
      .limit(1);
    if (clash.length > 0) throw duplicateName('label', name);
  }
}
