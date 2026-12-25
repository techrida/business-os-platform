// What happens to a work item after it exists (US-209): an assignee's progress (state and internal comments), the
// Kanban move, relations between items, the comment thread, and the items a saved view selects. The item rules (row
// lock, version, state groups, who may progress, DTOs) are PmWorkItemsService's, reused rather than restated, so the
// two services cannot drift apart. Writes take the project lock first, like every PM write.
//
// Decisions the stream spec left open:
// - Relations: the table keeps one relation per ORDERED pair (A->B), whatever its type. POST sets that pair's type:
//   a new pair is inserted, an existing one has its type replaced, the same type again changes nothing. B->A is a
//   separate pair. DELETE names the pair and the type and answers 404 when that relation is not there.
// - Relations and comments are rows of their own, not fields of the item DTO, so they do not bump the item version:
//   a client holding the item is not forced into a 409 because someone commented.
// - The progress body's `comment` is plain text (the contracts call it `comment`, not `commentHtml`), so it is
//   HTML-escaped before it is stored as `comment_html`; the comments route takes editor HTML as `commentHtml`.
// - A move that lands on the exact sort order of another live item of the target state renumbers that column with
//   the moved item placed just before the item it collided with; the moved item then ends at version + 2.
// - A view read returns the items in sort order like the list; the view's display filters are the client's.
import type { PmRelationType, PmWorkItemDto } from '@bos/contracts';
import {
  documents,
  documentVersions,
  pmSavedViews,
  pmWorkItemComments,
  pmWorkItemRelations,
  pmWorkItems,
  scoped,
} from '@bos/db';
import { SORT_ORDER_STEP, sortOrderAfter, sortOrderBetween } from '@bos/pm-core';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lt, ne, type SQL, sql } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import { type DocumentDto, toVersionDto } from '../../../platform/documents/documents.service';
import { PM_WORK_ITEM_OWNER_TYPE } from '../milestones/shared-documents/pm-document-owner.policies';
import {
  assertCanMoveWorkItem,
  assertProjectEditable,
  assertProjectReach,
  lockProject,
  type PmProject,
  workItemReadFilter,
} from '../pm-access';
import { notFound, unprocessable } from '../pm-errors';
import { withPmTx } from '../pm-tx';
import { PmCaller } from '../pm.caller';
import {
  completedAtFor,
  PmWorkItemsService,
  referenceErrorOr,
  stripHtml,
  type WorkItemRow,
  type WorkItemUpdate,
} from './pm-work-items.service';
import {
  type PmViewFilters,
  viewFiltersToExpression,
  workItemExpressionToSql,
} from './work-item-filter.sql';

export interface PmWorkItemProgressInput {
  expectedVersion: number;
  stateId?: string | undefined;
  comment?: string | undefined;
}

export type MovePmWorkItemInput = {
  expectedVersion: number;
  stateId?: string | undefined;
} & ({ sortOrder: number } | { position: 'end' });

/**
 * The sort order a move stores. With `renumberBefore`, no order fits where the card goes: the column is renumbered
 * with the card just before the first other item whose sort order is at least that value (last, for Infinity).
 */
interface MovePlacement {
  sortOrder: number;
  renumberBefore?: number;
}

export interface PmRelationInput {
  relatedWorkItemId: string;
  relationType: PmRelationType;
}

/** The contracts have no relation DTO yet; this is the shape the routes answer with. */
export interface PmWorkItemRelationDto {
  id: string;
  workItemId: string;
  relatedWorkItemId: string;
  relationType: PmRelationType;
  createdBy: string | null;
  createdAt: string;
}

/** The contracts have no comment DTO yet; this is the shape the routes answer with. */
export interface PmWorkItemCommentDto {
  id: string;
  workItemId: string;
  authorUserId: string;
  commentHtml: string;
  createdAt: string;
  updatedAt: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

type RelationRow = typeof pmWorkItemRelations.$inferSelect;
type CommentRow = typeof pmWorkItemComments.$inferSelect;
type DocumentRow = typeof documents.$inferSelect;
type VersionRow = typeof documentVersions.$inferSelect;

function relationDto(row: RelationRow): PmWorkItemRelationDto {
  return {
    id: row.id,
    workItemId: row.workItemId,
    relatedWorkItemId: row.relatedWorkItemId,
    relationType: row.relationType,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function commentDto(row: CommentRow): PmWorkItemCommentDto {
  return {
    id: row.id,
    workItemId: row.workItemId,
    authorUserId: row.authorUserId,
    commentHtml: row.commentHtml,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function documentDto(row: DocumentRow, versions: readonly VersionRow[]): DocumentDto {
  return {
    id: row.id,
    ownerType: row.ownerType,
    ownerId: row.ownerId,
    currentVersionId: row.currentVersionId,
    createdAt: row.createdAt.toISOString(),
    versions: versions.map(toVersionDto),
  };
}

/** An archived item is frozen until restored; comments and relations on it are refused like field edits. */
function assertNotArchived(item: WorkItemRow): void {
  if (item.archivedAt !== null) {
    throw unprocessable('workItemId', 'work_item_archived', 'This work item is archived.');
  }
}

@Injectable()
export class PmWorkItemActivityService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
    private readonly items: PmWorkItemsService,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Progress and move

  /**
   * An assignee's update: a state change and/or an internal comment. The PM and writers on the project may do the
   * same; anyone else gets 403 `not_assignee`, or 404 when the item read rule hides the item. The version is checked even for a comment alone, because the body
   * always names one; only a state change bumps it.
   */
  async progress(
    projectId: string,
    workItemId: string,
    body: PmWorkItemProgressInput,
  ): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        const item = await this.items.lockWorkItem(tx, scope, principal, project, workItemId);
        // Only the state is an item field here; the comment is the progress action itself, open to any assignee.
        await this.items.assertCanProgress(tx, scope, principal, project, item, {
          stateId: body.stateId,
        });
        assertProjectEditable(project);
        this.items.assertWritable(item, body.expectedVersion);

        if (body.stateId !== undefined && body.stateId !== item.stateId) {
          const to = await this.items.stateInProject(tx, scope, projectId, body.stateId);
          const from = await this.items.stateInProject(tx, scope, projectId, item.stateId);
          const set: WorkItemUpdate = { stateId: to.id };
          const completedAt = completedAtFor(from.group, to.group);
          if (completedAt !== undefined) set.completedAt = completedAt;
          await this.items.bumpVersion(tx, scope, item, set);
        }
        if (body.comment !== undefined) {
          await this.insertComment(tx, scope, item, principal.userId, escapeHtml(body.comment));
        }
        return this.items.loadDto(tx, scope, projectId, item.id);
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /**
   * Kanban drag: the posted sort order (and state, when given) is stored as is, unless it ties with another live item
   * of the target state. The client computed the midpoint of its neighbours, so a tie means its view was stale or the
   * column ran out of room there: the card goes just before the item it hit, in the gap above that item when there is
   * one, else by renumbering the column. A drop below the last card posts `position: 'end'` instead, since past
   * Number.MAX_SAFE_INTEGER there is no order to post: the card goes one step past the last item, or last in a
   * renumbered column. The route has already required `pm.work_item.read`; writers, the PM and the project's team
   * move cards (D3, assertCanMoveWorkItem). The body carries no other field, so every other edit stays with writers.
   */
  async move(
    projectId: string,
    workItemId: string,
    body: MovePmWorkItemInput,
  ): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        await assertCanMoveWorkItem(tx, scope, principal, project);
        assertProjectEditable(project);
        const item = await this.items.lockWorkItem(tx, scope, principal, project, workItemId);
        this.items.assertWritable(item, body.expectedVersion);

        const targetStateId = body.stateId ?? item.stateId;
        const otherCards = (where?: SQL) =>
          scoped(scope).where(
            pmWorkItems,
            and(
              eq(pmWorkItems.projectId, projectId),
              eq(pmWorkItems.stateId, targetStateId),
              isNull(pmWorkItems.archivedAt),
              ne(pmWorkItems.id, item.id),
              where,
            ),
          );
        // Indexed probes (0225's tenant, organization, project, state, sort order index), not the whole column.
        const placement =
          'position' in body
            ? await this.placeAtEnd(tx, otherCards)
            : await this.placeAt(tx, otherCards, body.sortOrder);

        const set: WorkItemUpdate = { sortOrder: placement.sortOrder };
        if (targetStateId !== item.stateId) {
          const to = await this.items.stateInProject(tx, scope, projectId, targetStateId);
          const from = await this.items.stateInProject(tx, scope, projectId, item.stateId);
          set.stateId = to.id;
          const completedAt = completedAtFor(from.group, to.group);
          if (completedAt !== undefined) set.completedAt = completedAt;
        }
        // The item must already sit in the target column: rebalanceState selects the column by state.
        await this.items.bumpVersion(tx, scope, item, set);
        const { renumberBefore } = placement;
        if (renumberBefore !== undefined) {
          const others = await tx
            .select({ id: pmWorkItems.id, sortOrder: pmWorkItems.sortOrder })
            .from(pmWorkItems)
            .where(otherCards())
            .orderBy(asc(pmWorkItems.sortOrder), asc(pmWorkItems.sequenceId));
          // The whole column is passed: rebalanceState leaves out any id it is not given, and such a row would keep
          // its old, possibly colliding, sort order.
          const ordered = others.map((other) => other.id);
          const at = others.findIndex((other) => other.sortOrder >= renumberBefore);
          ordered.splice(at === -1 ? ordered.length : at, 0, item.id);
          await this.items.rebalanceState(tx, scope, projectId, targetStateId, ordered);
        }
        return this.items.loadDto(tx, scope, projectId, item.id);
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /** Where a move to `sortOrder` lands: there, or in the gap just above the item it ties with, or by renumbering. */
  private async placeAt(
    tx: DbTransaction,
    otherCards: (where?: SQL) => SQL | undefined,
    sortOrder: number,
  ): Promise<MovePlacement> {
    const [tie] = await tx
      .select({ id: pmWorkItems.id })
      .from(pmWorkItems)
      .where(otherCards(eq(pmWorkItems.sortOrder, sortOrder)))
      .limit(1);
    if (tie === undefined) return { sortOrder };
    const [above] = await tx
      .select({ sortOrder: pmWorkItems.sortOrder })
      .from(pmWorkItems)
      .where(otherCards(lt(pmWorkItems.sortOrder, sortOrder)))
      .orderBy(desc(pmWorkItems.sortOrder))
      .limit(1);
    // Sort orders are positive, so the top of the column is the gap above 0.
    const gap = sortOrderBetween(above?.sortOrder ?? 0, sortOrder);
    return gap.ok ? { sortOrder: gap.sortOrder } : { sortOrder, renumberBefore: sortOrder };
  }

  /** Where a move to the end of the column lands: one step past its last item, or last after renumbering. */
  private async placeAtEnd(
    tx: DbTransaction,
    otherCards: (where?: SQL) => SQL | undefined,
  ): Promise<MovePlacement> {
    const [last] = await tx
      .select({ sortOrder: pmWorkItems.sortOrder })
      .from(pmWorkItems)
      .where(otherCards())
      .orderBy(desc(pmWorkItems.sortOrder))
      .limit(1);
    if (last === undefined) return { sortOrder: SORT_ORDER_STEP };
    const after = sortOrderAfter(last.sortOrder);
    return after.ok
      ? { sortOrder: after.sortOrder }
      : { sortOrder: last.sortOrder, renumberBefore: Number.POSITIVE_INFINITY };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Relations

  /** Sets the relation of the ordered pair (item -> related); see the file header for the duplicate-pair rule. */
  async setRelation(
    projectId: string,
    workItemId: string,
    body: PmRelationInput,
  ): Promise<PmWorkItemRelationDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withPmTx(this.db, scope, actor, async (tx) => {
      const { project, item } = await this.lockForRelations(
        tx,
        scope,
        principal,
        projectId,
        workItemId,
      );
      if (body.relatedWorkItemId === item.id) {
        throw unprocessable(
          'relatedWorkItemId',
          'relation_self',
          'A work item cannot be related to itself.',
        );
      }
      const [related] = await tx
        .select({ id: pmWorkItems.id })
        .from(pmWorkItems)
        .where(
          scoped(scope).where(
            pmWorkItems,
            and(
              eq(pmWorkItems.projectId, projectId),
              eq(pmWorkItems.id, body.relatedWorkItemId),
              // An item the caller may not read is answered like one outside the project.
              workItemReadFilter(principal, project),
            ),
          ),
        )
        .limit(1);
      if (related === undefined) {
        throw unprocessable(
          'relatedWorkItemId',
          'related_not_in_project',
          'The related work item is not a work item of this project.',
        );
      }

      // Under the project lock no other writer can insert the same pair between this read and the write.
      const [existing] = await tx
        .select()
        .from(pmWorkItemRelations)
        .where(this.pairWhere(scope, item.id, body.relatedWorkItemId))
        .limit(1);
      if (existing !== undefined) {
        if (existing.relationType === body.relationType) return relationDto(existing);
        const [updated] = await tx
          .update(pmWorkItemRelations)
          .set({ relationType: body.relationType })
          .where(scoped(scope).where(pmWorkItemRelations, eq(pmWorkItemRelations.id, existing.id)))
          .returning();
        if (updated === undefined) throw new Error('pm relation update returned no row');
        return relationDto(updated);
      }
      const [inserted] = await tx
        .insert(pmWorkItemRelations)
        .values(
          scoped(scope).values({
            projectId,
            workItemId: item.id,
            relatedWorkItemId: body.relatedWorkItemId,
            relationType: body.relationType,
            createdBy: principal.userId,
          }),
        )
        .returning();
      if (inserted === undefined) throw new Error('pm relation insert returned no row');
      return relationDto(inserted);
    });
  }

  /** Removes the relation of that pair and type; 404 when there is none. */
  async removeRelation(
    projectId: string,
    workItemId: string,
    body: PmRelationInput,
  ): Promise<void> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    await withPmTx(this.db, scope, actor, async (tx) => {
      const { item } = await this.lockForRelations(tx, scope, principal, projectId, workItemId);
      const deleted = await tx
        .delete(pmWorkItemRelations)
        .where(
          and(
            this.pairWhere(scope, item.id, body.relatedWorkItemId),
            eq(pmWorkItemRelations.relationType, body.relationType),
          ),
        )
        .returning({ id: pmWorkItemRelations.id });
      if (deleted.length === 0) throw notFound('Relation');
    });
  }

  /** Relations of the item, oldest first, to whoever may read it (workItemReadFilter); 404 otherwise. */
  async listRelations(projectId: string, workItemId: string): Promise<PmWorkItemRelationDto[]> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.items.loadReachableProject(tx, scope, principal, projectId);
        const item = await this.loadWorkItem(
          tx,
          scope,
          projectId,
          workItemId,
          workItemReadFilter(principal, project),
        );
        const rows = await tx
          .select()
          .from(pmWorkItemRelations)
          .where(
            scoped(scope).where(pmWorkItemRelations, eq(pmWorkItemRelations.workItemId, item.id)),
          )
          .orderBy(asc(pmWorkItemRelations.createdAt), asc(pmWorkItemRelations.id));
        return rows.map(relationDto);
      },
      READ_ONLY,
    );
  }

  /**
   * Live documents attached to the item with their versions, oldest first, to whoever may read the item
   * (workItemReadFilter); 404 otherwise.
   */
  async listDocuments(projectId: string, workItemId: string): Promise<DocumentDto[]> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.items.loadReachableProject(tx, scope, principal, projectId);
        const item = await this.loadWorkItem(
          tx,
          scope,
          projectId,
          workItemId,
          workItemReadFilter(principal, project),
        );
        const rows = await tx
          .select()
          .from(documents)
          .where(
            scoped(scope).where(
              documents,
              and(
                eq(documents.ownerType, PM_WORK_ITEM_OWNER_TYPE),
                eq(documents.ownerId, item.id),
                isNull(documents.removedAt),
              ),
            ),
          )
          .orderBy(asc(documents.createdAt), asc(documents.id));
        if (rows.length === 0) return [];
        const versions = await tx
          .select()
          .from(documentVersions)
          .where(
            scoped(scope).where(
              documentVersions,
              inArray(
                documentVersions.documentId,
                rows.map((row) => row.id),
              ),
            ),
          )
          .orderBy(asc(documentVersions.version));
        const byDocument = new Map<string, VersionRow[]>();
        for (const version of versions) {
          const list = byDocument.get(version.documentId) ?? [];
          list.push(version);
          byDocument.set(version.documentId, list);
        }
        return rows.map((row) => documentDto(row, byDocument.get(row.id) ?? []));
      },
      READ_ONLY,
    );
  }

  /**
   * Relations are structure: `pm.work_item.write` reach on the project (403), on a live item of it that the caller
   * may read (404 otherwise). Returns the locked project too, for the read rule on the other item of the pair.
   */
  private async lockForRelations(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    projectId: string,
    workItemId: string,
  ): Promise<{ project: PmProject; item: WorkItemRow }> {
    const project = await lockProject(tx, scope, projectId);
    await assertProjectReach(tx, scope, principal, 'pm.work_item.write', project, {
      onDeny: 'forbidden',
    });
    assertProjectEditable(project);
    const item = await this.items.lockWorkItem(tx, scope, principal, project, workItemId);
    assertNotArchived(item);
    return { project, item };
  }

  private pairWhere(scope: TxScope, workItemId: string, relatedWorkItemId: string): SQL {
    return scoped(scope).where(
      pmWorkItemRelations,
      and(
        eq(pmWorkItemRelations.workItemId, workItemId),
        eq(pmWorkItemRelations.relatedWorkItemId, relatedWorkItemId),
      ),
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Comments (internal: never shown to customers)

  /** Live comments, oldest first, to whoever may read the item (workItemReadFilter); 404 otherwise. */
  async listComments(projectId: string, workItemId: string): Promise<PmWorkItemCommentDto[]> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.items.loadReachableProject(tx, scope, principal, projectId);
        const item = await this.loadWorkItem(
          tx,
          scope,
          projectId,
          workItemId,
          workItemReadFilter(principal, project),
        );
        const rows = await tx
          .select()
          .from(pmWorkItemComments)
          .where(
            scoped(scope).where(
              pmWorkItemComments,
              and(eq(pmWorkItemComments.workItemId, item.id), isNull(pmWorkItemComments.deletedAt)),
            ),
          )
          .orderBy(asc(pmWorkItemComments.createdAt), asc(pmWorkItemComments.id));
        return rows.map(commentDto);
      },
      READ_ONLY,
    );
  }

  async addComment(
    projectId: string,
    workItemId: string,
    commentHtml: string,
  ): Promise<PmWorkItemCommentDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        const item = await this.items.lockWorkItem(tx, scope, principal, project, workItemId);
        await this.items.assertCanProgress(tx, scope, principal, project, item, {});
        assertProjectEditable(project);
        assertNotArchived(item);
        return commentDto(await this.insertComment(tx, scope, item, principal.userId, commentHtml));
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /**
   * Soft-deletes the caller's own comment. Nobody deletes another person's comment, the PM included: the thread is
   * the record of what was said. Deleting is a progress action like posting, so an author who has since been taken
   * off the item (or off the team) is refused: 404 when the item read rule no longer shows them the item (an `own`
   * reader), `not_assignee` when it does. A deleted or unknown comment is 404.
   */
  async deleteComment(projectId: string, workItemId: string, commentId: string): Promise<void> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    await withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'pm.work_item.read', project, {
        onDeny: 'not_found',
      });
      const item = await this.items.lockWorkItem(tx, scope, principal, project, workItemId);
      await this.items.assertCanProgress(tx, scope, principal, project, item, {});
      assertProjectEditable(project);
      assertNotArchived(item);
      const [comment] = await tx
        .select({ id: pmWorkItemComments.id, authorUserId: pmWorkItemComments.authorUserId })
        .from(pmWorkItemComments)
        .where(
          scoped(scope).where(
            pmWorkItemComments,
            and(
              eq(pmWorkItemComments.workItemId, item.id),
              eq(pmWorkItemComments.id, commentId),
              isNull(pmWorkItemComments.deletedAt),
            ),
          ),
        )
        .for('no key update');
      if (comment === undefined) throw notFound('Comment');
      if (comment.authorUserId !== principal.userId) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'You can delete only your own comments.',
          reason: 'not_author',
        });
      }
      await tx
        .update(pmWorkItemComments)
        .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
        .where(scoped(scope).where(pmWorkItemComments, eq(pmWorkItemComments.id, comment.id)));
    });
  }

  private async insertComment(
    tx: DbTransaction,
    scope: TxScope,
    item: WorkItemRow,
    authorUserId: string,
    commentHtml: string,
  ): Promise<CommentRow> {
    const [row] = await tx
      .insert(pmWorkItemComments)
      .values(
        scoped(scope).values({
          projectId: item.projectId,
          workItemId: item.id,
          authorUserId,
          commentHtml,
          commentStripped: stripHtml(commentHtml),
        }),
      )
      .returning();
    if (row === undefined) throw new Error('pm comment insert returned no row');
    return row;
  }

  /**
   * The item row without a lock, for reads (a row lock is refused in a read-only transaction); `visible` is the
   * caller's read rule, so an item they may not see is a 404.
   */
  private async loadWorkItem(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string,
    visible: SQL | undefined,
  ): Promise<WorkItemRow> {
    const [row] = await tx
      .select()
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(eq(pmWorkItems.projectId, projectId), eq(pmWorkItems.id, workItemId), visible),
        ),
      );
    if (row === undefined) throw notFound('Work item');
    return row;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Saved views

  /**
   * The items a saved view selects, with the list's reach, item read rule and order. A private view of someone else
   * answers 404 like a missing one. A malformed stored filter is 422 `invalid_filter`.
   */
  async listForView(
    projectId: string,
    viewId: string,
    query: { includeArchived?: boolean | undefined },
  ): Promise<PmWorkItemDto[]> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.items.loadReachableProject(tx, scope, principal, projectId);
        const [view] = await tx
          .select({
            filters: pmSavedViews.filters,
            shared: pmSavedViews.shared,
            ownedBy: pmSavedViews.ownedBy,
          })
          .from(pmSavedViews)
          .where(
            scoped(scope).where(
              pmSavedViews,
              and(eq(pmSavedViews.projectId, projectId), eq(pmSavedViews.id, viewId)),
            ),
          );
        if (view === undefined || (!view.shared && view.ownedBy !== principal.userId)) {
          throw notFound('View');
        }
        const filter = workItemExpressionToSql(
          viewFiltersToExpression(view.filters as PmViewFilters),
        );
        const conditions: SQL[] = [eq(pmWorkItems.projectId, projectId)];
        const visible = workItemReadFilter(principal, project);
        if (visible !== undefined) conditions.push(visible);
        if (query.includeArchived !== true) conditions.push(isNull(pmWorkItems.archivedAt));
        if (filter !== undefined) conditions.push(filter);
        const rows = await tx
          .select()
          .from(pmWorkItems)
          .where(scoped(scope).where(pmWorkItems, and(...conditions)))
          .orderBy(asc(pmWorkItems.sortOrder), asc(pmWorkItems.sequenceId));
        return this.items.toDtos(tx, scope, rows);
      },
      READ_ONLY,
    );
  }
}
