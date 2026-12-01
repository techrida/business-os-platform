// Customer projections for US-218/219. Strict output contracts keep staff-only fields off the wire.
import {
  PortalProjectSummarySchema,
  PortalProjectMilestoneSchema,
  PortalProjectCommentSchema,
  PortalSharedDocumentSchema,
  portalProjectStatusOf,
} from '@bos/contracts';
import {
  projects,
  projectMilestones,
  projectDeliverables,
  projectPortalComments,
  documents,
  documentVersions,
  projectSharedDocuments,
  users,
  scoped,
} from '@bos/db';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { DbTransaction as Tx, TxScope } from '../../platform/db/tx';

export async function summaries(tx: Tx, scope: TxScope, partyId: string, id?: string) {
  const visible = scoped(scope).where(
    projectMilestones,
    and(eq(projectMilestones.projectId, projects.id), eq(projectMilestones.customerVisible, true)),
  );
  const progress = tx
    .select({
      pct: sql<number>`coalesce(round(100.0 * count(*) filter (where ${projectMilestones.status} = 'accepted') / nullif(count(*),0)),0)::int`,
    })
    .from(projectMilestones)
    .where(visible);
  const rows = await tx
    .select({
      id: projects.id,
      code: projects.code,
      name: projects.name,
      status: projects.status,
      plannedStart: projects.plannedStart,
      plannedEnd: projects.plannedEnd,
      projectManagerName: users.displayName,
      progressPct: sql<number>`(${progress})`,
    })
    .from(projects)
    .innerJoin(
      users,
      and(eq(users.id, projects.projectManagerUserId), eq(users.tenantId, projects.tenantId)),
    )
    .where(
      scoped(scope).where(
        projects,
        and(eq(projects.customerPartyId, partyId), id ? eq(projects.id, id) : undefined),
      ),
    )
    .orderBy(projects.code);
  return rows.flatMap((row) => {
    const view = projectSummary(row);
    return view ? [view] : [];
  });
}

type SummaryRow = Pick<
  typeof projects.$inferSelect,
  'id' | 'code' | 'name' | 'status' | 'plannedStart' | 'plannedEnd'
> & { projectManagerName: string | null; progressPct: number };

export function projectSummary(row: SummaryRow) {
  const status = portalProjectStatusOf(row.status);
  return status
    ? PortalProjectSummarySchema.parse({
        id: row.id,
        code: row.code,
        name: row.name,
        status,
        plannedStart: row.plannedStart,
        plannedEnd: row.plannedEnd,
        projectManagerName: row.projectManagerName?.trim() || 'Project manager',
        progressPct: row.progressPct,
      })
    : null;
}

export async function milestones(tx: Tx, scope: TxScope, projectId: string, milestoneId?: string) {
  const m = projectMilestones,
    d = projectDeliverables;
  const rows = await tx
    .select({
      id: m.id,
      title: m.title,
      dueDate: m.dueDate,
      status: m.status,
      requiresCustomerSignOff: m.requiresCustomerSignOff,
      deliverableId: d.id,
      deliverableTitle: d.title,
      deliverableStatus: d.status,
    })
    .from(m)
    .leftJoin(
      d,
      and(
        eq(d.milestoneId, m.id),
        eq(d.projectId, m.projectId),
        eq(d.tenantId, m.tenantId),
        eq(d.organizationId, m.organizationId),
      ),
    )
    .where(
      scoped(scope).where(
        m,
        and(
          eq(m.projectId, projectId),
          eq(m.customerVisible, true),
          milestoneId ? eq(m.id, milestoneId) : undefined,
        ),
      ),
    )
    .orderBy(m.seq, d.createdAt, d.id);
  const result = new Map<string, ReturnType<typeof PortalProjectMilestoneSchema.parse>>();
  for (const row of rows) {
    let milestone = result.get(row.id);
    if (!milestone) {
      milestone = {
        id: row.id,
        title: row.title,
        dueDate: row.dueDate,
        status: row.status,
        requiresCustomerSignOff: row.requiresCustomerSignOff,
        deliverables: [],
      };
      result.set(row.id, milestone);
    }
    if (row.deliverableId && row.deliverableStatus && row.deliverableTitle !== null)
      milestone.deliverables.push({
        id: row.deliverableId,
        title: row.deliverableTitle,
        status: row.deliverableStatus,
      });
  }
  return Array.from(result.values(), (value) => PortalProjectMilestoneSchema.parse(value));
}

export async function comments(tx: Tx, scope: TxScope, projectId: string, id?: string) {
  const c = projectPortalComments;
  const rows = await tx
    .select({
      id: c.id,
      authorName: users.displayName,
      authorKind: c.authorKind,
      body: c.body,
      createdAt: c.createdAt,
    })
    .from(c)
    .innerJoin(users, and(eq(users.id, c.authorUserId), eq(users.tenantId, c.tenantId)))
    .where(
      scoped(scope).where(
        c,
        and(eq(c.projectId, projectId), isNull(c.deletedAt), id ? eq(c.id, id) : undefined),
      ),
    )
    .orderBy(c.createdAt, c.id);
  return rows.map((r) =>
    PortalProjectCommentSchema.parse({
      id: r.id,
      authorName: r.authorName?.trim() || (r.authorKind === 'customer' ? 'Customer' : 'Staff'),
      authorKind: r.authorKind,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
    }),
  );
}

export async function sharedDocuments(tx: Tx, scope: TxScope, projectId: string, id?: string) {
  const s = projectSharedDocuments;
  const rows = await tx
    .select({
      id: s.id,
      documentId: s.documentId,
      kind: s.kind,
      fileName: documentVersions.filename,
      sharedBy: s.sharedBy,
      createdAt: s.createdAt,
    })
    .from(s)
    .innerJoin(
      documents,
      and(
        eq(documents.id, s.documentId),
        eq(documents.tenantId, s.tenantId),
        eq(documents.organizationId, s.organizationId),
      ),
    )
    .innerJoin(
      documentVersions,
      and(
        eq(
          documentVersions.id,
          tx
            .select({ id: documentVersions.id })
            .from(documentVersions)
            .where(eq(documentVersions.documentId, documents.id))
            .orderBy(desc(documentVersions.version))
            .limit(1),
        ),
        eq(documentVersions.status, 'clean'),
        eq(documentVersions.documentId, documents.id),
      ),
    )
    .where(
      scoped(scope).where(
        s,
        and(eq(s.projectId, projectId), isNull(documents.removedAt), id ? eq(s.id, id) : undefined),
      ),
    )
    .orderBy(s.createdAt, s.id);
  return rows.map((r) =>
    PortalSharedDocumentSchema.parse({
      id: r.id,
      documentId: r.documentId,
      kind: r.kind,
      fileName: r.fileName,
      sharedBy: r.sharedBy,
      createdAt: r.createdAt.toISOString(),
    }),
  );
}
