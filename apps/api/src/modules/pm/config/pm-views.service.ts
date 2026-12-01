// A project's saved views (a named filter and layout). Rules:
// - A view is visible to its owner, and to everyone with project reach once `shared`. A private view of someone
//   else answers 404 on every route, so its existence does not leak.
// - A private view is changed and deleted by its owner only. A shared view is the team's: anyone with
//   `pm.view.write` reach on the project may change or delete it, unless the owner has locked it, which leaves both
//   to the owner (403). Locking, unlocking and sharing stay with the owner, so nobody else can lock the team out of
//   a view or take it private. The contract DTO carries no lock flag, so `isLocked` is accepted on update only and
//   never returned.
// - Filters are checked when they are saved, with the same translation the view's item read uses, so a view that
//   saves cannot fail later with 422 `invalid_filter`.
// - Reads use `pm.work_item.read` like every other PM read; writes need `pm.view.write`.
// - Applying a view to the work-item list belongs to the work-items module, not here.
import { type PmSavedViewDto, PmDisplayFiltersSchema, PmViewFiltersSchema } from '@bos/contracts';
import { pmSavedViews, scoped } from '@bos/db';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, or, sql } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { notFound, staleVersion } from '../pm-errors';
import { PmCaller } from '../pm.caller';
import {
  type PmViewFilters,
  viewFiltersToExpression,
  workItemExpressionToSql,
} from '../work-items/work-item-filter.sql';
import {
  type CreatePmSavedViewBody,
  pmConfigRead,
  pmConfigWrite,
  type UpdatePmSavedViewBody,
} from './pm-config.shared';

const VIEW_COLUMNS = {
  id: pmSavedViews.id,
  projectId: pmSavedViews.projectId,
  name: pmSavedViews.name,
  filters: pmSavedViews.filters,
  displayFilters: pmSavedViews.displayFilters,
  ownerUserId: pmSavedViews.ownedBy,
  shared: pmSavedViews.shared,
  version: pmSavedViews.version,
};

type ViewRow = Omit<PmSavedViewDto, 'filters' | 'displayFilters'> & {
  filters: unknown;
  displayFilters: unknown;
};

type LockableViewRow = ViewRow & { isLocked: boolean };

/** jsonb comes back untyped; every row was written through these schemas, so a parse failure is a real bug. */
function toDto(row: ViewRow): PmSavedViewDto {
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    ownerUserId: row.ownerUserId,
    shared: row.shared,
    version: row.version,
    filters: PmViewFiltersSchema.parse(row.filters),
    displayFilters: PmDisplayFiltersSchema.parse(row.displayFilters),
  };
}

/** 422 `invalid_filter` (or `unsupported_filter`) on `filters`, before any transaction opens. */
function assertFiltersApply(filters: PmViewFilters | undefined): void {
  if (filters !== undefined) workItemExpressionToSql(viewFiltersToExpression(filters));
}

function viewOwnerOnly(): ForbiddenException {
  return new ForbiddenException({
    code: 'view_owner_only',
    message: 'Only the owner of this view can change it.',
  });
}

@Injectable()
export class PmViewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  list(projectId: string): Promise<PmSavedViewDto[]> {
    return pmConfigRead(this.db, this.caller, projectId, async ({ tx, scope, principal }) => {
      const rows = await tx
        .select(VIEW_COLUMNS)
        .from(pmSavedViews)
        .where(
          scoped(scope).where(
            pmSavedViews,
            and(
              eq(pmSavedViews.projectId, projectId),
              or(eq(pmSavedViews.shared, true), eq(pmSavedViews.ownedBy, principal.userId)),
            ),
          ),
        )
        .orderBy(asc(pmSavedViews.sortOrder), asc(pmSavedViews.createdAt));
      return rows.map(toDto);
    });
  }

  get(projectId: string, viewId: string): Promise<PmSavedViewDto> {
    return pmConfigRead(this.db, this.caller, projectId, async ({ tx, scope, principal }) =>
      toDto(await this.findVisible(tx, scope, principal, projectId, viewId)),
    );
  }

  create(projectId: string, body: CreatePmSavedViewBody): Promise<PmSavedViewDto> {
    assertFiltersApply(body.filters);
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.view.write',
      projectId,
      async ({ tx, scope, principal }) => {
        const [row] = await tx
          .insert(pmSavedViews)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            projectId,
            name: body.name,
            filters: body.filters,
            displayFilters: body.displayFilters,
            shared: body.shared,
            ownedBy: principal.userId,
          })
          .returning(VIEW_COLUMNS);
        return toDto(row as ViewRow);
      },
    );
  }

  update(projectId: string, viewId: string, body: UpdatePmSavedViewBody): Promise<PmSavedViewDto> {
    assertFiltersApply(body.filters);
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.view.write',
      projectId,
      async ({ tx, scope, principal }) => {
        const view = await this.findChangeable(tx, scope, principal, projectId, viewId);
        // Only a real change is the owner's: a client resending the whole form names the current values too.
        const ownerOnly =
          (body.isLocked !== undefined && body.isLocked !== view.isLocked) ||
          (body.shared !== undefined && body.shared !== view.shared);
        if (ownerOnly && view.ownerUserId !== principal.userId) throw viewOwnerOnly();
        if (view.version !== body.expectedVersion) throw staleVersion('view');
        const [row] = await tx
          .update(pmSavedViews)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.filters !== undefined ? { filters: body.filters } : {}),
            ...(body.displayFilters !== undefined ? { displayFilters: body.displayFilters } : {}),
            ...(body.shared !== undefined ? { shared: body.shared } : {}),
            ...(body.isLocked !== undefined ? { isLocked: body.isLocked } : {}),
            version: sql`${pmSavedViews.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(scoped(scope).where(pmSavedViews, eq(pmSavedViews.id, view.id)))
          .returning(VIEW_COLUMNS);
        return toDto(row as ViewRow);
      },
    );
  }

  remove(projectId: string, viewId: string): Promise<void> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.view.write',
      projectId,
      async ({ tx, scope, principal }) => {
        const view = await this.findChangeable(tx, scope, principal, projectId, viewId);
        await tx
          .delete(pmSavedViews)
          .where(scoped(scope).where(pmSavedViews, eq(pmSavedViews.id, view.id)));
      },
    );
  }

  private async findVisible(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    projectId: string,
    viewId: string,
  ): Promise<LockableViewRow> {
    const [row] = await tx
      .select({ ...VIEW_COLUMNS, isLocked: pmSavedViews.isLocked })
      .from(pmSavedViews)
      .where(
        scoped(scope).where(
          pmSavedViews,
          and(eq(pmSavedViews.projectId, projectId), eq(pmSavedViews.id, viewId)),
        ),
      );
    if (row === undefined || (!row.shared && row.ownerUserId !== principal.userId)) {
      throw notFound('View');
    }
    return row;
  }

  /**
   * 404 when the caller cannot see the view at all; 403 when it is someone else's locked view. A private view that
   * is visible is the caller's own, and a shared unlocked one is open to every writer the route let through.
   */
  private async findChangeable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    projectId: string,
    viewId: string,
  ): Promise<LockableViewRow> {
    const view = await this.findVisible(tx, scope, principal, projectId, viewId);
    if (view.isLocked && view.ownerUserId !== principal.userId) throw viewOwnerOnly();
    return view;
  }
}
