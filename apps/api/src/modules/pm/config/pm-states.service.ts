// A project's workflow states (Kanban columns). Rules:
// - Every project keeps at least one state in each of the five groups and exactly one default (the state a new
//   work item starts in). Production never seeds them (P5-U3 does at handover acceptance).
// - A new state goes after every existing state of the project (MAX(sequence) + one step); the client reorders by
//   PATCHing `sequence`. Placing it inside its own group would need a midpoint per group for little gain, since
//   boards group columns by `group` anyway.
// - The update body carries no expectedVersion (contracts): the last write under the project lock wins.
// - A state is never deleted while any work item, archived included, still points at it.
import type { PmStateDto } from '@bos/contracts';
import { pmStates, pmWorkItems, scoped } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';

import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { notFound, unprocessable } from '../pm-errors';
import { PmCaller } from '../pm.caller';
import {
  type CreatePmStateBody,
  duplicateName,
  PM_CONFIG_SEQUENCE_STEP,
  pmConfigRead,
  pmConfigWrite,
  type UpdatePmStateBody,
} from './pm-config.shared';

const STATE_COLUMNS = {
  id: pmStates.id,
  projectId: pmStates.projectId,
  name: pmStates.name,
  group: pmStates.group,
  color: pmStates.color,
  sequence: pmStates.sequence,
  isDefault: pmStates.isDefault,
};

type StateRow = PmStateDto;

@Injectable()
export class PmStatesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PmCaller,
  ) {}

  list(projectId: string): Promise<PmStateDto[]> {
    return pmConfigRead(this.db, this.caller, projectId, ({ tx, scope }) =>
      tx
        .select(STATE_COLUMNS)
        .from(pmStates)
        .where(scoped(scope).where(pmStates, eq(pmStates.projectId, projectId)))
        .orderBy(asc(pmStates.sequence), asc(pmStates.name)),
    );
  }

  create(projectId: string, body: CreatePmStateBody): Promise<PmStateDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.state.write',
      projectId,
      async ({ tx, scope }) => {
        await this.assertNameFree(tx, scope, projectId, body.name);
        const [last] = await tx
          .select({ max: sql<number | null>`max(${pmStates.sequence})` })
          .from(pmStates)
          .where(scoped(scope).where(pmStates, eq(pmStates.projectId, projectId)));
        const sequence = (last?.max ?? 0) + PM_CONFIG_SEQUENCE_STEP;
        const [row] = await tx
          .insert(pmStates)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            projectId,
            name: body.name,
            group: body.group,
            color: body.color,
            sequence,
            isDefault: false,
          })
          .returning(STATE_COLUMNS);
        return row as StateRow;
      },
    );
  }

  update(projectId: string, stateId: string, body: UpdatePmStateBody): Promise<PmStateDto> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.state.write',
      projectId,
      async ({ tx, scope }) => {
        const state = await this.findState(tx, scope, projectId, stateId);
        if (body.name !== undefined && body.name !== state.name) {
          await this.assertNameFree(tx, scope, projectId, body.name, stateId);
        }
        if (body.isDefault === true && !state.isDefault) {
          // pm_states_one_default_per_project is a partial unique index checked per row, so the old default
          // must be cleared before the new one is set, in this same transaction.
          await tx
            .update(pmStates)
            .set({ isDefault: false, version: sql`${pmStates.version} + 1`, updatedAt: sql`now()` })
            .where(
              scoped(scope).where(
                pmStates,
                and(eq(pmStates.projectId, projectId), eq(pmStates.isDefault, true)),
              ),
            );
        }
        const [row] = await tx
          .update(pmStates)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.color !== undefined ? { color: body.color } : {}),
            ...(body.sequence !== undefined ? { sequence: body.sequence } : {}),
            ...(body.isDefault === true ? { isDefault: true } : {}),
            version: sql`${pmStates.version} + 1`,
            updatedAt: sql`now()`,
          })
          .where(scoped(scope).where(pmStates, eq(pmStates.id, stateId)))
          .returning(STATE_COLUMNS);
        return row as StateRow;
      },
    );
  }

  remove(projectId: string, stateId: string): Promise<void> {
    return pmConfigWrite(
      this.db,
      this.caller,
      'pm.state.write',
      projectId,
      async ({ tx, scope }) => {
        const state = await this.findState(tx, scope, projectId, stateId);
        if (state.isDefault) {
          throw unprocessable(
            'stateId',
            'default_state',
            'This is the default state of the project. Make another state the default first.',
          );
        }
        const used = await tx
          .select({ id: pmWorkItems.id })
          .from(pmWorkItems)
          .where(
            scoped(scope).where(
              pmWorkItems,
              and(eq(pmWorkItems.projectId, projectId), eq(pmWorkItems.stateId, stateId)),
            ),
          )
          .limit(1);
        if (used.length > 0) {
          throw unprocessable(
            'stateId',
            'state_in_use',
            'Work items (archived ones included) are still in this state. Move them first.',
          );
        }
        const siblings = await tx
          .select({ id: pmStates.id })
          .from(pmStates)
          .where(
            scoped(scope).where(
              pmStates,
              and(
                eq(pmStates.projectId, projectId),
                eq(pmStates.group, state.group),
                ne(pmStates.id, stateId),
              ),
            ),
          )
          .limit(1);
        if (siblings.length === 0) {
          throw unprocessable(
            'stateId',
            'last_state_in_group',
            `This is the only ${state.group} state of the project; every project keeps one per group.`,
          );
        }
        await tx.delete(pmStates).where(scoped(scope).where(pmStates, eq(pmStates.id, stateId)));
      },
    );
  }

  private async findState(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    stateId: string,
  ): Promise<StateRow> {
    const [row] = await tx
      .select(STATE_COLUMNS)
      .from(pmStates)
      .where(
        scoped(scope).where(
          pmStates,
          and(eq(pmStates.projectId, projectId), eq(pmStates.id, stateId)),
        ),
      );
    if (row === undefined) throw notFound('State');
    return row;
  }

  /** Case-insensitive, stricter than the exact-match unique constraint, so "Done" and "done" never sit together. */
  private async assertNameFree(
    tx: DbTransaction,
    scope: TxScope,
    projectId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const clash = await tx
      .select({ id: pmStates.id })
      .from(pmStates)
      .where(
        scoped(scope).where(
          pmStates,
          and(
            eq(pmStates.projectId, projectId),
            sql`lower(btrim(${pmStates.name})) = ${name.trim().toLowerCase()}`,
            ...(exceptId !== undefined ? [ne(pmStates.id, exceptId)] : []),
          ),
        ),
      )
      .limit(1);
    if (clash.length > 0) throw duplicateName('state', name);
  }
}
