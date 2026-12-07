// Chart, role and link changes that wait for a second Finance person (P7 unit F04). While the books are in setup a
// change applies at once; from trial on it is stored in gl_config_changes and sent for approval, and applies when
// approved (GlConfigChangeSubject).
import {
  GL_CONFIG_CHANGE_DOCUMENT_TYPE,
  GlConfigChangePayloadSchema,
  type GlConfigChangeDto,
  type GlConfigChangeListQuery,
  type GlConfigChangePayload,
  type ReferenceName,
  type VersionBody,
} from '@bos/contracts';
import { glAccounts, glBooks, glConfigChanges, scoped, users } from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsCaller } from './gl-accounts.caller';
import { configChangeDto, configChangeSummary } from './gl-accounts.rules';
import { GlAccountsService } from './gl-accounts.service';

/** What a chart, role or link write answers: applied now (200 or 201) or waiting (202). */
export type GlWriteResult<T> =
  { status: 200 | 201; body: T } | { status: 202; body: GlConfigChangeDto };

/** Thrown inside the transaction so it rolls back (idempotency claim included); the caller answers 422. */
export class NoEligibleApprover extends Error {
  constructor() {
    super('no eligible approver');
  }
}

export const isNoEligibleApprover = (error: unknown): error is NoEligibleApprover =>
  error instanceof NoEligibleApprover;

const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/**
 * One chart write, shared by the three services: a user actor, the transaction, and the Idempotency-Key replay
 * keyed to the entity and the row. The stored status is the real one (200, 201 or 202), so a replay answers the same.
 * A blocked approval rolls everything back and answers 422 NO_ELIGIBLE_APPROVER.
 */
export async function runGlCommand<T>(
  db: Db,
  caller: GlAccountsCaller,
  command: string,
  key: string,
  id: string | null,
  body: unknown,
  work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<GlWriteResult<T>>,
): Promise<GlWriteResult<T>> {
  const { scope, actor } = caller.current();
  if (actor.kind !== 'user') throw forbidden();
  try {
    return await withTx(db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => {
          const result = await work(tx, scope, actor);
          return { status: result.status, response: result.body };
        },
      );
      return { status: done.status, body: done.response } as GlWriteResult<T>;
    });
  } catch (error) {
    if (!isNoEligibleApprover(error)) throw error;
    throw new UnprocessableEntityException({
      code: 'NO_ELIGIBLE_APPROVER',
      message: 'This change cannot be sent for approval: no other Finance person can approve it',
    });
  }
}

const changeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Change not found' });

@Injectable()
export class GlConfigChangesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    @Inject(forwardRef(() => GlAccountsService))
    private readonly accounts: Pick<
      GlAccountsService,
      'validate' | 'applyCreate' | 'applyUpdate' | 'applyRetire' | 'applyTemplate'
    >,
    @Inject(forwardRef(() => GlAccountMapService))
    private readonly map: Pick<
      GlAccountMapService,
      'linkOwnerReferences' | 'applyRoles' | 'applyLinks'
    >,
  ) {}

  /** The entity's books state; an entity whose books row was never written has not started (setup). */
  async booksState(tx: DbTransaction, scope: TxScope): Promise<'setup' | 'trial' | 'live'> {
    const [row] = await tx
      .select({ state: glBooks.state })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    return row?.state ?? 'setup';
  }

  /** Applies the write at once in setup books; otherwise checks it, stores it and sends it for approval (202). */
  async route<T>(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payload: GlConfigChangePayload,
    applyNow: () => Promise<{ status: 200 | 201; body: T }>,
  ): Promise<GlWriteResult<T>> {
    if ((await this.booksState(tx, scope)) === 'setup') return await applyNow();
    await this.accounts.validate(tx, scope, payload);
    const references = await this.snapshotReferences(tx, scope, payload);
    const summary = configChangeSummary(
      payload,
      new Map(references.map((ref) => [ref.id, ref.name])),
    );
    const [row] = await tx
      .insert(glConfigChanges)
      .values({ ...scope, kind: payload.kind, payload, summary, requestedBy: actor.id })
      .returning();
    const approval = await this.approvals.submit(tx, {
      documentType: GL_CONFIG_CHANGE_DOCUMENT_TYPE,
      documentId: row!.id,
      title: summary,
      snapshot: { kind: payload.kind, summary, payload, references },
      facts: { kind: payload.kind },
      requesterUserId: actor.id,
      submittedByUserId: actor.id,
      sodUserIds: [actor.id],
    });
    if (approval.status === 'blocked') throw new NoEligibleApprover();
    await tx
      .update(glConfigChanges)
      .set({ approvalRequestId: approval.requestId, updatedAt: new Date() })
      .where(scoped(scope).where(glConfigChanges, eq(glConfigChanges.id, row!.id)));
    await this.audit.record(tx, {
      action: 'gl.config_change.requested',
      entityType: 'gl_config_changes',
      entityId: row!.id,
      after: { kind: payload.kind, summary, approvalRequestId: approval.requestId },
    });
    return { status: 202, body: await this.dto(tx, scope, row!.id) };
  }

  /** Freeze the account and owner labels at submission, so a subsequent rename cannot change what was proposed. */
  private async snapshotReferences(
    tx: DbTransaction,
    scope: TxScope,
    payload: GlConfigChangePayload,
  ): Promise<ReferenceName[]> {
    const ids = new Set<string>();
    const add = (id: string | null | undefined) => {
      if (id != null) ids.add(id);
    };
    switch (payload.kind) {
      case 'account_create':
        add(payload.body.parentId);
        break;
      case 'account_update':
        add(payload.accountId);
        add(payload.body.account.parentId);
        break;
      case 'account_retire':
        add(payload.accountId);
        break;
      case 'roles_set':
        for (const role of payload.body.roles) add(role.glAccountId);
        break;
      case 'links_set':
        for (const link of payload.body.links) add(link.glAccountId);
        break;
      case 'template_load':
        break;
    }
    const rows =
      ids.size === 0
        ? []
        : await tx
            .select({ id: glAccounts.id, code: glAccounts.code, name: glAccounts.name })
            .from(glAccounts)
            .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, [...ids])));
    const names = rows.map((row) => ({ id: row.id, name: `${row.code} ${row.name}` }));
    if (payload.kind === 'links_set')
      names.push(...(await this.map.linkOwnerReferences(tx, scope, payload.body)));
    return names;
  }

  /** The entity's changes, newest first, with the total for X-Total-Count. */
  list(query: GlConfigChangeListQuery): Promise<{ rows: GlConfigChangeDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    const filter =
      query.status === undefined ? undefined : eq(glConfigChanges.status, query.status);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rows = await this.rowsWithNames(tx, scope, filter)
          .orderBy(desc(glConfigChanges.createdAt), desc(glConfigChanges.id))
          .limit(query.limit)
          .offset(query.offset);
        const [total] = await tx
          .select({ n: count() })
          .from(glConfigChanges)
          .where(scoped(scope).where(glConfigChanges, filter));
        return {
          rows: rows.map((r) => configChangeDto(r.change, nameOf(r))),
          total: total?.n ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  /** The requester takes back a pending change: the approval request is cancelled and the change is withdrawn. */
  async withdraw(id: string, body: VersionBody, key: string): Promise<GlConfigChangeDto> {
    const result = await runGlCommand<GlConfigChangeDto>(
      this.db,
      this.caller,
      'gl_config_change.withdraw',
      key,
      id,
      body,
      async (tx, scope, actor) => {
        const row = await this.lock(tx, scope, id);
        if (row === undefined) throw changeNotFound();
        if (row.requestedBy !== actor.id) {
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Only the person who asked for this change can withdraw it',
            reason: 'not_requester',
          });
        }
        if (row.version !== body.expectedVersion) {
          throw new ConflictException({
            code: 'conflict',
            message: 'This change changed since you opened it',
          });
        }
        if (row.status !== 'pending_approval' || row.approvalRequestId === null) {
          throw new ConflictException({
            code: 'invalid_transition',
            message: 'Only a change waiting for approval can be withdrawn',
          });
        }
        await this.approvals.cancel(tx, row.approvalRequestId, 'Withdrawn by the requester', actor);
        await tx
          .update(glConfigChanges)
          .set({ status: 'withdrawn', version: row.version + 1, updatedAt: new Date() })
          .where(scoped(scope).where(glConfigChanges, eq(glConfigChanges.id, id)));
        await this.audit.record(tx, {
          action: 'gl.config_change.withdrawn',
          entityType: 'gl_config_changes',
          entityId: id,
          before: { status: 'pending_approval' },
          after: { status: 'withdrawn' },
        });
        return { status: 200, body: await this.dto(tx, scope, id) };
      },
    );
    return result.body;
  }

  /** The approval of the change went through: apply it in the deciding transaction, then tell the requester. */
  async applyApproved(tx: DbTransaction, changeId: string): Promise<void> {
    const { scope, actor } = await this.txContext(tx, changeId);
    const row = await this.lock(tx, scope, changeId);
    if (row === undefined) throw new Error(`gl_config_change ${changeId} not found`);
    if (row.status !== 'pending_approval') return;
    const payload = GlConfigChangePayloadSchema.parse(row.payload);
    switch (payload.kind) {
      case 'account_create':
        await this.accounts.applyCreate(tx, scope, actor, payload.body);
        break;
      case 'account_update':
        await this.accounts.applyUpdate(tx, scope, actor, payload.accountId, payload.body);
        break;
      case 'account_retire':
        await this.accounts.applyRetire(tx, scope, actor, payload.accountId, payload.body);
        break;
      case 'template_load':
        await this.accounts.applyTemplate(tx, scope, actor);
        break;
      case 'roles_set':
        await this.map.applyRoles(tx, scope, actor, payload.body);
        break;
      case 'links_set':
        await this.map.applyLinks(tx, scope, actor, payload.body);
        break;
    }
    const now = new Date();
    await tx
      .update(glConfigChanges)
      .set({ status: 'applied', appliedAt: now, version: row.version + 1, updatedAt: now })
      .where(scoped(scope).where(glConfigChanges, eq(glConfigChanges.id, changeId)));
    await this.audit.record(tx, {
      action: 'gl.config_change.applied',
      entityType: 'gl_config_changes',
      entityId: changeId,
      after: { status: 'applied' },
    });
    await this.decidedNotice(tx, row, 'Chart change approved');
  }

  /** A returned or rejected change has no draft to go back to: it is closed without applying. */
  async markRejected(tx: DbTransaction, changeId: string): Promise<void> {
    const { scope } = await this.txContext(tx, changeId);
    const row = await this.lock(tx, scope, changeId);
    if (row === undefined) throw new Error(`gl_config_change ${changeId} not found`);
    if (row.status !== 'pending_approval') return;
    await tx
      .update(glConfigChanges)
      .set({ status: 'rejected', version: row.version + 1, updatedAt: new Date() })
      .where(scoped(scope).where(glConfigChanges, eq(glConfigChanges.id, changeId)));
    await this.audit.record(tx, {
      action: 'gl.config_change.rejected',
      entityType: 'gl_config_changes',
      entityId: changeId,
      after: { status: 'rejected' },
    });
    await this.decidedNotice(tx, row, 'Chart change rejected');
  }

  private decidedNotice(
    tx: DbTransaction,
    row: { id: string; requestedBy: string; summary: string },
    title: string,
  ): Promise<void> {
    return this.notify.notifyUser(tx, {
      userId: row.requestedBy,
      title,
      body: row.summary,
      link: '/accounting/accounts',
      dedupeKey: `gl.config_change:${row.id}:decided`,
    });
  }

  /** The scope and actor the approval engine set on its transaction. */
  private async txContext(
    tx: DbTransaction,
    changeId: string,
  ): Promise<{ scope: TxScope; actor: Actor }> {
    const context = await readTxContext(tx);
    return {
      scope: context.scope,
      actor: {
        kind: context.actorKind as Actor['kind'],
        id: context.actorId,
        correlationId: `gl-config-change:${changeId}`,
      },
    };
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string) {
    const [row] = await tx
      .select()
      .from(glConfigChanges)
      .where(scoped(scope).where(glConfigChanges, eq(glConfigChanges.id, id)))
      .for('update');
    return row;
  }

  private rowsWithNames(tx: DbTransaction, scope: TxScope, filter?: SQL) {
    return tx
      .select({ change: glConfigChanges, displayName: users.displayName, email: users.email })
      .from(glConfigChanges)
      .leftJoin(
        users,
        and(
          eq(users.tenantId, glConfigChanges.tenantId),
          eq(users.id, glConfigChanges.requestedBy),
        ),
      )
      .where(scoped(scope).where(glConfigChanges, filter))
      .$dynamic();
  }

  private async dto(tx: DbTransaction, scope: TxScope, id: string): Promise<GlConfigChangeDto> {
    const [row] = await this.rowsWithNames(tx, scope, eq(glConfigChanges.id, id));
    if (row === undefined) throw changeNotFound();
    return configChangeDto(row.change, nameOf(row));
  }
}

const nameOf = (row: { displayName: string | null; email: string | null }): string =>
  row.displayName ?? row.email ?? 'Unknown person';
