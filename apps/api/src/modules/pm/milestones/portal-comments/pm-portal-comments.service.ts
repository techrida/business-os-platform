// The staff side of the project thread shared with the customer (project_portal_comments, US-218). Internal notes
// never live here: whatever staff write is shown to the customer. Anyone who reaches the project with
// `project.read` may read and write it (reads 404 and writes 403 outside reach); each person deletes only their own
// staff comment, softly, so the thread's history stays in the table. A completed or cancelled project is closed like
// every other PM write (422 `project_read_only`, after reach so an outsider still gets 403): its thread can be read,
// not added to or pruned.
import { projectPortalComments, scoped } from '@bos/db';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import {
  assertProjectEditable,
  assertProjectReach,
  loadProject,
  lockProject,
} from '../../pm-access';
import { notFound } from '../../pm-errors';
import { withPmTx } from '../../pm-tx';
import { PmCaller } from '../../pm.caller';

type CommentRow = typeof projectPortalComments.$inferSelect;

export interface PmPortalCommentDto {
  id: string;
  projectId: string;
  authorUserId: string;
  authorKind: CommentRow['authorKind'];
  body: string;
  createdAt: string;
}

function toDto(row: CommentRow): PmPortalCommentDto {
  return {
    id: row.id,
    projectId: row.projectId,
    authorUserId: row.authorUserId,
    authorKind: row.authorKind,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class PmPortalCommentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  /** The live thread, oldest first, customer and staff comments together. */
  async list(projectId: string): Promise<{ items: PmPortalCommentDto[] }> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await loadProject(tx, scope, projectId);
        await assertProjectReach(tx, scope, principal, 'project.read', project, {
          onDeny: 'not_found',
        });
        const rows = await tx
          .select()
          .from(projectPortalComments)
          .where(
            scoped(scope).where(
              projectPortalComments,
              and(
                eq(projectPortalComments.projectId, projectId),
                isNull(projectPortalComments.deletedAt),
              ),
            ),
          )
          .orderBy(asc(projectPortalComments.createdAt), asc(projectPortalComments.id));
        return { items: rows.map(toDto) };
      },
      READ_ONLY,
    );
  }

  /** `body` arrives trimmed and 1 to 10,000 characters long (the contract schema). */
  async create(projectId: string, body: string): Promise<PmPortalCommentDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'project.read', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);
      const [row] = await tx
        .insert(projectPortalComments)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          projectId,
          authorUserId: principal.userId,
          authorKind: 'staff',
          body,
        })
        .returning();
      if (row === undefined) throw new Error('pm portal comments: the insert returned no row');
      return toDto(row);
    });
  }

  /** Soft delete of the caller's own staff comment. 404 when absent or already deleted; 403 for anyone else's. */
  async remove(projectId: string, commentId: string): Promise<void> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    await withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'project.read', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);
      const where = scoped(scope).where(
        projectPortalComments,
        and(
          eq(projectPortalComments.projectId, projectId),
          eq(projectPortalComments.id, commentId),
          isNull(projectPortalComments.deletedAt),
        ),
      );
      const [comment] = await tx
        .select({
          authorUserId: projectPortalComments.authorUserId,
          authorKind: projectPortalComments.authorKind,
        })
        .from(projectPortalComments)
        .where(where)
        .for('no key update');
      if (comment === undefined) throw notFound('Comment');
      if (comment.authorKind !== 'staff' || comment.authorUserId !== principal.userId) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'You can delete only your own comments.',
          reason: 'out_of_scope',
        });
      }
      await tx
        .update(projectPortalComments)
        .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
        .where(where);
    });
  }
}
