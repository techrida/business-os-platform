// The `project` comment subject (US-113, unit C01): comments on a project follow `project.read` as the project pages
// apply it (projectReadWhere: the manager and team members with `own`, every project of the entity with `all`).
import { projects, scoped } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { CommentSubject } from '../comments/comment-subject';
import { projectReadWhere } from './projects-lifecycle.service';

export class ProjectCommentSubject implements CommentSubject {
  readonly type = 'project';

  async read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean> {
    if (principal.orgKind !== 'staff') return false;
    const scope = { tenantId: principal.tenantId, organizationId: principal.organizationId };
    const rows = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.id, id),
          eq(projects.tenantId, principal.tenantId),
          eq(projects.organizationId, principal.organizationId),
          projectReadWhere(principal, scope),
        ),
      )
      .limit(1);
    return rows.length === 1;
  }

  async label(tx: DbTransaction, scope: TxScope, id: string): Promise<string> {
    const [row] = await tx
      .select({ code: projects.code, name: projects.name })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.id, id)));
    return row === undefined ? '' : `${row.code} ${row.name}`;
  }

  async ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const [row] = await tx
      .select({ owner: projects.projectManagerUserId })
      .from(projects)
      .where(scoped(scope).where(projects, eq(projects.id, id)));
    return row?.owner ?? null;
  }

  link(id: string): string {
    return `/projects/${id}`;
  }
}
