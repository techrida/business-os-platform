// Work items of a project (US-209): list, read, create, edit, assign and archive. Every write runs in withPmTx and
// locks the project row first (0224's lock order), so all writers of one project are serialised: the sequence
// MAX+1, the default sort order and the label/cycle/assignee set replacements below rely on that lock rather than
// on their own row locks.
import type {
  CreatePmWorkItemBody,
  PmStateGroup,
  PmWorkItemDto,
  UpdatePmWorkItemBody,
} from '@bos/contracts';
import {
  pmCycles,
  pmCycleWorkItems,
  pmLabels,
  pmStates,
  pmWorkItemAssignees,
  pmWorkItemLabels,
  pmWorkItems,
  projectMilestones,
  projectTeamMembers,
  scoped,
} from '@bos/db';
import { rebalanceSortOrders, SORT_ORDER_STEP, sortOrderAfter } from '@bos/pm-core';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { pgErrorCode } from '../../../platform/db/busy';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, type TxScope, withTx } from '../../../platform/db/tx';
import {
  assertIsProjectManager,
  assertProjectEditable,
  assertProjectReach,
  loadProject,
  lockProject,
  type PmProject,
  workItemReadFilter,
} from '../pm-access';
import { notAssignee, notFound, staleVersion, unprocessable } from '../pm-errors';
import { withPmTx } from '../pm-tx';
import { PmCaller } from '../pm.caller';
import { workItemFilterToSql } from './work-item-filter.sql';

export interface ListPmWorkItemsQuery {
  /** A pm-core encoded filter expression; validated (and refused with 422) by workItemFilterToSql. */
  filters?: string | undefined;
  includeArchived?: boolean | undefined;
}

export interface AssignPmWorkItemBody {
  expectedVersion: number;
  assigneeUserIds: string[];
}

export type WorkItemRow = typeof pmWorkItems.$inferSelect;
export type WorkItemUpdate = PgUpdateSetSource<typeof pmWorkItems>;

/** The fields an assignee without write reach may change on PATCH (besides naming the version they read). */
const ASSIGNEE_FIELDS: ReadonlySet<string> = new Set([
  'expectedVersion',
  'stateId',
  'descriptionHtml',
]);

const MAX_CAUSE_DEPTH = 5;

/**
 * The foreign keys and checks a request can still break after the pre-checks (a row deleted between the check and
 * the insert, or a value the pre-checks do not cover), answered as the 422 the pre-check would have given.
 */
const CONSTRAINT_FIELDS: Readonly<Record<string, { field: string; code: string }>> = {
  pm_work_items_state_fk: { field: 'stateId', code: 'state_not_in_project' },
  pm_work_items_parent_fk: { field: 'parentId', code: 'parent_not_in_project' },
  pm_work_items_parent_check: { field: 'parentId', code: 'parent_loop' },
  pm_work_items_milestone_fk: { field: 'milestoneId', code: 'milestone_not_in_project' },
  pm_work_items_dates_check: { field: 'targetDate', code: 'dates_out_of_order' },
  pm_work_item_labels_label_fk: { field: 'labelIds', code: 'label_not_in_project' },
  pm_cycle_work_items_cycle_fk: { field: 'cycleId', code: 'cycle_not_in_project' },
  pm_work_item_assignees_team_member_fk: {
    field: 'assigneeUserIds',
    code: 'assignee_not_team_member',
  },
};

function pgConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

/**
 * A foreign-key (23503) or check (23514) violation as a 422 naming the field. Called outside the transaction: after
 * the violation Postgres has aborted it, so no statement could run inside it any more.
 */
export function referenceErrorOr(error: unknown): unknown {
  const code = pgErrorCode(error);
  if (code !== '23503' && code !== '23514') return error;
  const constraint = pgConstraint(error);
  const known = constraint === undefined ? undefined : CONSTRAINT_FIELDS[constraint];
  if (known !== undefined) {
    return unprocessable(known.field, known.code, 'A value of this field is not allowed here.');
  }
  return unprocessable(
    'body',
    code === '23503' ? 'reference_not_found' : 'invalid_value',
    'The request names a record that does not exist in this project or a value that is not allowed.',
  );
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/**
 * The plain text kept in `description_stripped` for search. A tag strip, not an HTML parser: the HTML is the
 * editor's own output, and the text only feeds search, so a stray `<` in odd markup costs a search hit at most.
 */
export function stripHtml(html: string): string {
  return withoutTags(html)
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Each `<` up to the next `>` becomes a space; a `<` with no `>` after it stays text. Same result as
 * `replace(/<[^>]*>/g, ' ')`, but one pass: that regex rescans the rest of the string from every unclosed `<`.
 */
function withoutTags(html: string): string {
  let out = '';
  let from = 0;
  for (;;) {
    const open = html.indexOf('<', from);
    const close = open === -1 ? -1 : html.indexOf('>', open + 1);
    if (close === -1) return out + html.slice(from);
    out += `${html.slice(from, open)} `;
    from = close + 1;
  }
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function dateTime(value: Date): string {
  return value.toISOString();
}

/**
 * The completed_at write a state change needs: set when the item enters the completed group, cleared when it
 * leaves it, untouched (undefined) when it stays on the same side.
 */
export function completedAtFor(
  fromGroup: PmStateGroup | null,
  toGroup: PmStateGroup,
): SQL | null | undefined {
  const wasCompleted = fromGroup === 'completed';
  const isCompleted = toGroup === 'completed';
  if (isCompleted && !wasCompleted) return sql`now()`;
  if (!isCompleted && wasCompleted) return null;
  return undefined;
}

/**
 * The helpers without `private` below (item lock, version bump, state and access rules, DTOs) are shared with
 * PmWorkItemActivityService (progress, move, relations, comments, view reads), so both apply one set of item rules.
 * They expect the caller's transaction, with the project already locked for writes.
 */
@Injectable()
export class PmWorkItemsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  // ---------------------------------------------------------------------------------------------------------------
  // Reads

  /** Live items of the project (archived too with `includeArchived`), in sort order, filtered by the expression. */
  async list(projectId: string, query: ListPmWorkItemsQuery): Promise<PmWorkItemDto[]> {
    // Parsed before the transaction: a malformed expression is the client's 422, not a reason to open one.
    const filter = workItemFilterToSql(query.filters);
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.loadReachableProject(tx, scope, principal, projectId);
        const conditions: SQL[] = [eq(pmWorkItems.projectId, projectId)];
        const visible = workItemReadFilter(principal, project);
        if (visible !== undefined) conditions.push(visible);
        if (query.includeArchived !== true) conditions.push(isNull(pmWorkItems.archivedAt));
        // The filter SQL is self-contained over pm_work_items (EXISTS / subselects for states, assignees, labels,
        // cycles), so the query stays a plain select from the one table with no join or alias.
        if (filter !== undefined) conditions.push(filter);
        const rows = await tx
          .select()
          .from(pmWorkItems)
          .where(scoped(scope).where(pmWorkItems, and(...conditions)))
          .orderBy(asc(pmWorkItems.sortOrder), asc(pmWorkItems.sequenceId));
        return this.toDtos(tx, scope, rows);
      },
      READ_ONLY,
    );
  }

  async getOne(projectId: string, workItemId: string): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const project = await this.loadReachableProject(tx, scope, principal, projectId);
        const rows = await tx
          .select()
          .from(pmWorkItems)
          .where(
            scoped(scope).where(
              pmWorkItems,
              and(
                eq(pmWorkItems.projectId, projectId),
                eq(pmWorkItems.id, workItemId),
                workItemReadFilter(principal, project),
              ),
            ),
          );
        const [dto] = await this.toDtos(tx, scope, rows);
        if (dto === undefined) throw notFound('Work item');
        return dto;
      },
      READ_ONLY,
    );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Writes

  /** US-209: only THE Project Manager creates; assignees given here must be on the project team. */
  async create(projectId: string, body: CreatePmWorkItemBody): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        assertIsProjectManager(principal, project);
        assertProjectEditable(project);
        const assigneeUserIds = unique(body.assigneeUserIds);
        if (assigneeUserIds.length > 0) {
          // The PM role holds the assign grant; this keeps a PM whose grant was narrowed from assigning by create.
          if (!can(principal, 'pm.work_item.assign').allowed) {
            throw new ForbiddenException({
              code: 'forbidden',
              message: 'You cannot assign people to work items.',
              reason: 'no_permission',
            });
          }
          await this.assertTeamMembers(tx, scope, projectId, assigneeUserIds);
        }

        const state =
          body.stateId === undefined
            ? await this.defaultState(tx, scope, projectId)
            : await this.stateInProject(tx, scope, projectId, body.stateId);
        if (body.parentId != null)
          await this.assertValidParent(tx, scope, projectId, null, body.parentId);
        if (body.milestoneId != null)
          await this.assertMilestoneInProject(tx, scope, projectId, body.milestoneId);
        if (body.cycleId != null)
          await this.assertCycleInProject(tx, scope, projectId, body.cycleId);
        const labelIds = unique(body.labelIds);
        await this.assertLabelsInProject(tx, scope, projectId, labelIds);

        const sequenceId = await this.nextSequenceId(tx, scope, projectId);
        const sortOrder =
          body.sortOrder ?? (await this.sortOrderAtEnd(tx, scope, projectId, state.id));
        const [inserted] = await tx
          .insert(pmWorkItems)
          .values(
            scoped(scope).values({
              projectId,
              sequenceId,
              name: body.name,
              descriptionHtml: body.descriptionHtml,
              descriptionStripped: stripHtml(body.descriptionHtml),
              priority: body.priority,
              stateId: state.id,
              parentId: body.parentId ?? null,
              milestoneId: body.milestoneId ?? null,
              estimateHours: body.estimateHours ?? null,
              sortOrder,
              startDate: body.startDate ?? null,
              targetDate: body.targetDate ?? null,
              completedAt: completedAtFor(null, state.group) ?? null,
              createdBy: principal.userId,
            }),
          )
          .returning({ id: pmWorkItems.id });
        if (inserted === undefined) throw new Error('pm work item insert returned no row');

        await this.replaceAssignees(tx, scope, projectId, inserted.id, assigneeUserIds);
        await this.replaceLabels(tx, scope, projectId, inserted.id, labelIds);
        await this.replaceCycle(tx, scope, projectId, inserted.id, body.cycleId ?? null);
        return this.loadDto(tx, scope, projectId, inserted.id);
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /**
   * A caller with `pm.work_item.write` reach may change every field here (assignees go through assign). The PM or an
   * assignee without that reach may change only the state and the description; anyone else gets 403, or 404 when
   * the item read rule hides the item from them.
   */
  async update(
    projectId: string,
    workItemId: string,
    body: UpdatePmWorkItemBody,
  ): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        const item = await this.lockWorkItem(tx, scope, principal, project, workItemId);
        await this.assertCanProgress(tx, scope, principal, project, item, body);
        assertProjectEditable(project);
        this.assertWritable(item, body.expectedVersion);

        const set: WorkItemUpdate = {};
        if (body.name !== undefined) set.name = body.name;
        if (body.descriptionHtml !== undefined) {
          set.descriptionHtml = body.descriptionHtml;
          set.descriptionStripped = stripHtml(body.descriptionHtml);
        }
        if (body.priority !== undefined) set.priority = body.priority;
        if (body.estimateHours !== undefined) set.estimateHours = body.estimateHours;
        if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder;
        if (body.startDate !== undefined) set.startDate = body.startDate;
        if (body.targetDate !== undefined) set.targetDate = body.targetDate;
        this.assertDatesInOrder(
          body.startDate === undefined ? item.startDate : body.startDate,
          body.targetDate === undefined ? item.targetDate : body.targetDate,
        );
        if (body.stateId !== undefined && body.stateId !== item.stateId) {
          const to = await this.stateInProject(tx, scope, projectId, body.stateId);
          const from = await this.stateInProject(tx, scope, projectId, item.stateId);
          set.stateId = to.id;
          const completedAt = completedAtFor(from.group, to.group);
          if (completedAt !== undefined) set.completedAt = completedAt;
        }
        if (body.parentId !== undefined) {
          if (body.parentId !== null)
            await this.assertValidParent(tx, scope, projectId, item.id, body.parentId);
          set.parentId = body.parentId;
        }
        if (body.milestoneId !== undefined) {
          if (body.milestoneId !== null) {
            await this.assertMilestoneInProject(tx, scope, projectId, body.milestoneId);
          }
          set.milestoneId = body.milestoneId;
        }
        if (body.cycleId !== undefined) {
          if (body.cycleId !== null)
            await this.assertCycleInProject(tx, scope, projectId, body.cycleId);
          await this.replaceCycle(tx, scope, projectId, item.id, body.cycleId);
        }
        if (body.labelIds !== undefined) {
          const labelIds = unique(body.labelIds);
          await this.assertLabelsInProject(tx, scope, projectId, labelIds);
          await this.replaceLabels(tx, scope, projectId, item.id, labelIds);
        }

        await this.bumpVersion(tx, scope, item, set);
        return this.loadDto(tx, scope, projectId, item.id);
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /** US-209: THE Project Manager replaces the assignee set; every assignee must be on the project team. */
  async assign(
    projectId: string,
    workItemId: string,
    body: AssignPmWorkItemBody,
  ): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    try {
      return await withPmTx(this.db, scope, actor, async (tx) => {
        const project = await lockProject(tx, scope, projectId);
        assertIsProjectManager(principal, project);
        assertProjectEditable(project);
        const item = await this.lockWorkItem(tx, scope, principal, project, workItemId);
        this.assertWritable(item, body.expectedVersion);
        const assigneeUserIds = unique(body.assigneeUserIds);
        await this.assertTeamMembers(tx, scope, projectId, assigneeUserIds);
        await this.replaceAssignees(tx, scope, projectId, item.id, assigneeUserIds);
        await this.bumpVersion(tx, scope, item, {});
        return this.loadDto(tx, scope, projectId, item.id);
      });
    } catch (error) {
      throw referenceErrorOr(error);
    }
  }

  /**
   * Archives the item (hidden from lists unless asked for). Archiving an archived item changes nothing and keeps its
   * version, so a retried request does not turn into a conflict for the next editor.
   */
  async archive(projectId: string, workItemId: string): Promise<PmWorkItemDto> {
    const { scope, actor } = this.caller.tx();
    const principal = this.caller.principal();
    return withPmTx(this.db, scope, actor, async (tx) => {
      const project = await lockProject(tx, scope, projectId);
      await assertProjectReach(tx, scope, principal, 'pm.work_item.write', project, {
        onDeny: 'forbidden',
      });
      assertProjectEditable(project);
      const item = await this.lockWorkItem(tx, scope, principal, project, workItemId);
      if (item.archivedAt === null) {
        await this.bumpVersion(tx, scope, item, { archivedAt: sql`now()` });
      }
      return this.loadDto(tx, scope, projectId, item.id);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Access

  async loadReachableProject(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    projectId: string,
  ): Promise<PmProject> {
    const project = await loadProject(tx, scope, projectId);
    await assertProjectReach(tx, scope, principal, 'pm.work_item.read', project, {
      onDeny: 'not_found',
    });
    return project;
  }

  /** Whether the caller holds `permission` with reach on this project (assertProjectReach without the throw). */
  private async hasProjectReach(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    permission: 'pm.work_item.write',
    project: PmProject,
  ): Promise<boolean> {
    try {
      await assertProjectReach(tx, scope, principal, permission, project, { onDeny: 'forbidden' });
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  /**
   * The progress rule: writers on the project (`pm.work_item.write` reach) edit freely. The PM and an assignee
   * (assignees are team members by foreign key) progress the item, which covers only the fields in ASSIGNEE_FIELDS:
   * being the PM is not a write grant, so a PM whose role lacks write is refused structure like anyone else. Anyone
   * else is refused with `not_assignee`. A field sent as `null` counts as a change, so clearing a parent or a date is
   * structure too.
   */
  async assertCanProgress(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    project: PmProject,
    item: WorkItemRow,
    body: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (await this.hasProjectReach(tx, scope, principal, 'pm.work_item.write', project)) return;
    const others = Object.keys(body).filter(
      (key) => body[key] !== undefined && !ASSIGNEE_FIELDS.has(key),
    );
    if (principal.userId === project.projectManagerUserId) {
      if (others.length > 0) {
        throw new ForbiddenException({
          code: 'forbidden',
          message:
            'Changing anything but the state and the description needs the work-item write grant.',
          reason: 'no_permission',
          fields: others,
        });
      }
      return;
    }
    if (!(await this.isAssignee(tx, scope, item.id, principal.userId))) throw notAssignee();
    if (others.length > 0) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'An assignee can change only the state and the description of a work item.',
        reason: 'assignee_fields_only',
        fields: others,
      });
    }
  }

  async isAssignee(
    tx: DbTransaction,
    scope: TxScope,
    workItemId: string,
    userId: string,
  ): Promise<boolean> {
    const rows = await tx
      .select({ id: pmWorkItemAssignees.id })
      .from(pmWorkItemAssignees)
      .where(
        scoped(scope).where(
          pmWorkItemAssignees,
          and(
            eq(pmWorkItemAssignees.workItemId, workItemId),
            eq(pmWorkItemAssignees.userId, userId),
          ),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /** One query for the whole set; 422 `assignee_not_team_member` on `assigneeUserIds` when any is not on the team. */
  private async assertTeamMembers(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    userIds: readonly string[],
  ): Promise<void> {
    if (userIds.length === 0) return;
    const rows = await tx
      .select({ userId: projectTeamMembers.userId })
      .from(projectTeamMembers)
      .where(
        scoped(scope).where(
          projectTeamMembers,
          and(
            eq(projectTeamMembers.projectId, projectId),
            inArray(projectTeamMembers.userId, [...userIds]),
          ),
        ),
      );
    const members = new Set(rows.map((r) => r.userId));
    if (userIds.some((id) => !members.has(id))) {
      throw unprocessable(
        'assigneeUserIds',
        'assignee_not_team_member',
        'Every assignee must be a member of the project team.',
      );
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Rows and rules shared by every work-item write

  /**
   * The item row, locked after the project (the same order every PM write takes; `project` is the row the caller
   * already locked). Scoped by project as well as id, and by the caller's read rule (workItemReadFilter), so an item
   * of another project, or one the caller may not see, answers 404 on every write exactly as on the reads.
   */
  async lockWorkItem(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    project: PmProject,
    workItemId: string,
  ): Promise<WorkItemRow> {
    const [row] = await tx
      .select()
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(
            eq(pmWorkItems.projectId, project.id),
            eq(pmWorkItems.id, workItemId),
            workItemReadFilter(principal, project),
          ),
        ),
      )
      .for('no key update');
    if (row === undefined) throw notFound('Work item');
    return row;
  }

  /** 422 on an archived item (it must be restored before it changes), then 409 on a stale `expectedVersion`. */
  assertWritable(item: WorkItemRow, expectedVersion: number): void {
    if (item.archivedAt !== null) {
      throw unprocessable('workItemId', 'work_item_archived', 'This work item is archived.');
    }
    if (item.version !== expectedVersion) throw staleVersion('work item');
  }

  private assertDatesInOrder(startDate: string | null, targetDate: string | null): void {
    if (startDate !== null && targetDate !== null && startDate > targetDate) {
      throw unprocessable(
        'targetDate',
        'dates_out_of_order',
        'The target date cannot be before the start date.',
      );
    }
  }

  /** Every item write goes through here: version + 1 and updated_at = now(), with the given column changes. */
  async bumpVersion(
    tx: DbTransaction,
    scope: TxScope,
    item: Pick<WorkItemRow, 'id' | 'projectId' | 'version'>,
    set: WorkItemUpdate,
  ): Promise<void> {
    const updated = await tx
      .update(pmWorkItems)
      .set({ ...set, version: item.version + 1, updatedAt: sql`now()` })
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(
            eq(pmWorkItems.projectId, item.projectId),
            eq(pmWorkItems.id, item.id),
            eq(pmWorkItems.version, item.version),
          ),
        ),
      )
      .returning({ id: pmWorkItems.id });
    if (updated.length === 0) throw staleVersion('work item');
  }

  private async defaultState(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
  ): Promise<{ id: string; group: PmStateGroup }> {
    const [row] = await tx
      .select({ id: pmStates.id, group: pmStates.group })
      .from(pmStates)
      .where(
        scoped(scope).where(
          pmStates,
          and(eq(pmStates.projectId, projectId), eq(pmStates.isDefault, true)),
        ),
      )
      .limit(1);
    if (row === undefined) {
      throw unprocessable('stateId', 'no_default_state', 'This project has no default state yet.');
    }
    return row;
  }

  /** The state and its group; 422 `state_not_in_project` when it is not a state of this project. */
  async stateInProject(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    stateId: string,
  ): Promise<{ id: string; group: PmStateGroup }> {
    const [row] = await tx
      .select({ id: pmStates.id, group: pmStates.group })
      .from(pmStates)
      .where(
        scoped(scope).where(
          pmStates,
          and(eq(pmStates.projectId, projectId), eq(pmStates.id, stateId)),
        ),
      )
      .limit(1);
    if (row === undefined) {
      throw unprocessable(
        'stateId',
        'state_not_in_project',
        'This state does not belong to the project.',
      );
    }
    return row;
  }

  /**
   * A parent must be a live item of the same project and must not be the item or one of its descendants. Walks up
   * from the parent, keeping the ids it has passed: a chain that comes back to one of them is a loop already in the
   * data (no constraint forbids one longer than a self link), and is refused like a new loop rather than extended.
   */
  private async assertValidParent(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string | null,
    parentId: string,
  ): Promise<void> {
    const [parent] = await tx
      .select({ id: pmWorkItems.id, archivedAt: pmWorkItems.archivedAt })
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(eq(pmWorkItems.projectId, projectId), eq(pmWorkItems.id, parentId)),
        ),
      )
      .limit(1);
    if (parent === undefined) {
      throw unprocessable(
        'parentId',
        'parent_not_in_project',
        'The parent is not a work item of this project.',
      );
    }
    if (parent.archivedAt !== null) {
      throw unprocessable('parentId', 'parent_archived', 'The parent work item is archived.');
    }
    // On create there is no item yet, so only a loop already in the parent's ancestry is refused.
    const hit = workItemId === null ? sql`looped` : sql`id = ${workItemId} OR looped`;
    const loop = await tx.execute<{ id: string }>(sql`
      WITH RECURSIVE chain(id, parent_id, seen, looped) AS (
        SELECT id, parent_id, ARRAY[id], false FROM app.pm_work_items
        WHERE tenant_id = ${scope.tenantId} AND organization_id = ${scope.organizationId}
          AND project_id = ${projectId} AND id = ${parentId}
        UNION ALL
        SELECT w.id, w.parent_id, c.seen || w.id, w.id = ANY(c.seen) FROM app.pm_work_items w
        JOIN chain c ON w.id = c.parent_id
        WHERE w.tenant_id = ${scope.tenantId} AND w.organization_id = ${scope.organizationId}
          AND w.project_id = ${projectId} AND NOT c.looped
      )
      SELECT id FROM chain WHERE ${hit} LIMIT 1`);
    if (loop.rows.length > 0) {
      throw unprocessable(
        'parentId',
        'parent_loop',
        'A work item cannot be nested under itself or its own sub-item.',
      );
    }
  }

  private async assertMilestoneInProject(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    milestoneId: string,
  ): Promise<void> {
    const rows = await tx
      .select({ id: projectMilestones.id })
      .from(projectMilestones)
      .where(
        scoped(scope).where(
          projectMilestones,
          and(eq(projectMilestones.projectId, projectId), eq(projectMilestones.id, milestoneId)),
        ),
      )
      .limit(1);
    if (rows.length === 0) {
      throw unprocessable(
        'milestoneId',
        'milestone_not_in_project',
        'This milestone does not belong to the project.',
      );
    }
  }

  /** A live (not archived) cycle of this project. */
  private async assertCycleInProject(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    cycleId: string,
  ): Promise<void> {
    const rows = await tx
      .select({ id: pmCycles.id })
      .from(pmCycles)
      .where(
        scoped(scope).where(
          pmCycles,
          and(
            eq(pmCycles.projectId, projectId),
            eq(pmCycles.id, cycleId),
            isNull(pmCycles.archivedAt),
          ),
        ),
      )
      .limit(1);
    if (rows.length === 0) {
      throw unprocessable(
        'cycleId',
        'cycle_not_in_project',
        'This cycle does not belong to the project.',
      );
    }
  }

  private async assertLabelsInProject(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    labelIds: readonly string[],
  ): Promise<void> {
    if (labelIds.length === 0) return;
    const rows = await tx
      .select({ id: pmLabels.id })
      .from(pmLabels)
      .where(
        scoped(scope).where(
          pmLabels,
          and(eq(pmLabels.projectId, projectId), inArray(pmLabels.id, [...labelIds])),
        ),
      );
    if (rows.length !== labelIds.length) {
      throw unprocessable(
        'labelIds',
        'label_not_in_project',
        'Every label must belong to the project.',
      );
    }
  }

  /** MAX+1 per project; correct only under the project lock, which every caller holds. */
  private async nextSequenceId(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
  ): Promise<number> {
    const [row] = await tx
      .select({
        next: sql<number>`COALESCE(MAX(${pmWorkItems.sequenceId}), 0) + 1`.mapWith(Number),
      })
      .from(pmWorkItems)
      .where(scoped(scope).where(pmWorkItems, eq(pmWorkItems.projectId, projectId)));
    return row?.next ?? 1;
  }

  /**
   * One step past the last live item of the state (SORT_ORDER_STEP in an empty column). When the column has run out
   * of room past its maximum it is renumbered first, keeping its order.
   */
  private async sortOrderAtEnd(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    stateId: string,
  ): Promise<number> {
    const [last] = await tx
      .select({ sortOrder: pmWorkItems.sortOrder })
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(
            eq(pmWorkItems.projectId, projectId),
            eq(pmWorkItems.stateId, stateId),
            isNull(pmWorkItems.archivedAt),
          ),
        ),
      )
      .orderBy(desc(pmWorkItems.sortOrder))
      .limit(1);
    if (last === undefined) return SORT_ORDER_STEP;
    const after = sortOrderAfter(last.sortOrder);
    if (after.ok) return after.sortOrder;
    const orders = await this.rebalanceState(tx, scope, projectId, stateId);
    return (orders.at(-1) ?? 0) + SORT_ORDER_STEP;
  }

  /**
   * Renumbers the live items of one state evenly (`rebalanceSortOrders`), in `orderedIds` order when given, else in
   * their current sort order. Each renumbered item is an item write, so it takes version + 1 like any other.
   * Returns the new sort orders in that order. A caller holding a row read before this call (a move) must re-read
   * it: its version has moved on, and a bumpVersion with the old one answers a false 409.
   */
  async rebalanceState(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    stateId: string,
    orderedIds?: readonly string[],
  ): Promise<number[]> {
    const rows = await tx
      .select({
        id: pmWorkItems.id,
        projectId: pmWorkItems.projectId,
        version: pmWorkItems.version,
      })
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(
            eq(pmWorkItems.projectId, projectId),
            eq(pmWorkItems.stateId, stateId),
            isNull(pmWorkItems.archivedAt),
          ),
        ),
      )
      .orderBy(asc(pmWorkItems.sortOrder), asc(pmWorkItems.sequenceId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered =
      orderedIds === undefined
        ? rows
        : orderedIds.flatMap((id) => {
            const row = byId.get(id);
            return row === undefined ? [] : [row];
          });
    const orders = rebalanceSortOrders(ordered.length);
    for (const [index, sortOrder] of orders.entries()) {
      const row = ordered[index];
      if (row !== undefined) await this.bumpVersion(tx, scope, row, { sortOrder });
    }
    return orders;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Set replacements (assignees, labels, cycle membership)

  private async replaceAssignees(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string,
    userIds: readonly string[],
  ): Promise<void> {
    await tx
      .delete(pmWorkItemAssignees)
      .where(
        scoped(scope).where(pmWorkItemAssignees, eq(pmWorkItemAssignees.workItemId, workItemId)),
      );
    if (userIds.length === 0) return;
    await tx
      .insert(pmWorkItemAssignees)
      .values(userIds.map((userId) => scoped(scope).values({ projectId, workItemId, userId })));
  }

  private async replaceLabels(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string,
    labelIds: readonly string[],
  ): Promise<void> {
    await tx
      .delete(pmWorkItemLabels)
      .where(scoped(scope).where(pmWorkItemLabels, eq(pmWorkItemLabels.workItemId, workItemId)));
    if (labelIds.length === 0) return;
    await tx
      .insert(pmWorkItemLabels)
      .values(labelIds.map((labelId) => scoped(scope).values({ projectId, workItemId, labelId })));
  }

  /** At most one cycle per item (unique on the item), so membership is replaced, never added to. */
  private async replaceCycle(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string,
    cycleId: string | null,
  ): Promise<void> {
    await tx
      .delete(pmCycleWorkItems)
      .where(scoped(scope).where(pmCycleWorkItems, eq(pmCycleWorkItems.workItemId, workItemId)));
    if (cycleId === null) return;
    await tx
      .insert(pmCycleWorkItems)
      .values(scoped(scope).values({ projectId, cycleId, workItemId }));
  }

  // ---------------------------------------------------------------------------------------------------------------
  // DTOs

  /** One item as the API answers it; 404 when it is not an item of this project. */
  async loadDto(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    workItemId: string,
  ): Promise<PmWorkItemDto> {
    const rows = await tx
      .select()
      .from(pmWorkItems)
      .where(
        scoped(scope).where(
          pmWorkItems,
          and(eq(pmWorkItems.projectId, projectId), eq(pmWorkItems.id, workItemId)),
        ),
      );
    const [dto] = await this.toDtos(tx, scope, rows);
    if (dto === undefined) throw notFound('Work item');
    return dto;
  }

  /** Rows to DTOs, in the given order, with one query each for assignees, labels and cycles of the whole batch. */
  async toDtos(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly WorkItemRow[],
  ): Promise<PmWorkItemDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    // One after another: the queries share the transaction's single connection.
    const assignees = await tx
      .select({ workItemId: pmWorkItemAssignees.workItemId, userId: pmWorkItemAssignees.userId })
      .from(pmWorkItemAssignees)
      .where(scoped(scope).where(pmWorkItemAssignees, inArray(pmWorkItemAssignees.workItemId, ids)))
      .orderBy(asc(pmWorkItemAssignees.createdAt), asc(pmWorkItemAssignees.userId));
    const labels = await tx
      .select({ workItemId: pmWorkItemLabels.workItemId, labelId: pmWorkItemLabels.labelId })
      .from(pmWorkItemLabels)
      .where(scoped(scope).where(pmWorkItemLabels, inArray(pmWorkItemLabels.workItemId, ids)))
      .orderBy(asc(pmWorkItemLabels.createdAt), asc(pmWorkItemLabels.labelId));
    const cycles = await tx
      .select({ workItemId: pmCycleWorkItems.workItemId, cycleId: pmCycleWorkItems.cycleId })
      .from(pmCycleWorkItems)
      .where(scoped(scope).where(pmCycleWorkItems, inArray(pmCycleWorkItems.workItemId, ids)));
    const group = <T extends { workItemId: string }, V>(
      list: readonly T[],
      value: (row: T) => V,
    ) => {
      const map = new Map<string, V[]>();
      for (const row of list) {
        const values = map.get(row.workItemId) ?? [];
        values.push(value(row));
        map.set(row.workItemId, values);
      }
      return map;
    };
    const assigneesById = group(assignees, (r) => r.userId);
    const labelsById = group(labels, (r) => r.labelId);
    const cycleById = new Map(cycles.map((c) => [c.workItemId, c.cycleId]));
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      sequenceId: r.sequenceId,
      name: r.name,
      descriptionHtml: r.descriptionHtml,
      stateId: r.stateId,
      priority: r.priority,
      startDate: r.startDate,
      targetDate: r.targetDate,
      sortOrder: r.sortOrder,
      parentId: r.parentId,
      milestoneId: r.milestoneId,
      cycleId: cycleById.get(r.id) ?? null,
      estimateHours: r.estimateHours,
      assigneeUserIds: assigneesById.get(r.id) ?? [],
      labelIds: labelsById.get(r.id) ?? [],
      completedAt: r.completedAt === null ? null : dateTime(r.completedAt),
      version: r.version,
      updatedAt: dateTime(r.updatedAt),
    }));
  }
}
