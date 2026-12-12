// Account roles and account links of one entity (P7 unit F04): which account each posting role uses, and which
// account a record of another module (an expense account, a bank account, a withholding code) posts to.
import {
  GL_ACCOUNT_ROLES,
  GL_LINK_OWNERS,
  type GlAccountLinkDto,
  type GlAccountLinkListQuery,
  type GlAccountRoleDto,
  type GlLinkOwnerDto,
  type ReferenceName,
  type SetGlAccountLinksBody,
  type SetGlAccountRolesBody,
} from '@bos/contracts';
import { glAccountLinks, glAccountRoles, glAccounts, scoped } from '@bos/db';
import {
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { GlLinkOwnerRegistry, type GlLinkOwnerRow } from '../../ledger/gl-link-owner.registry';
import { GlAccountsCaller } from './gl-accounts.caller';
import { GlAccountError, latestRoles, notPostable } from './gl-accounts.service';
import {
  GlConfigChangesService,
  runGlCommand,
  type GlWriteResult,
} from './gl-config-changes.service';

const accountNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Account not found' });

@Injectable()
export class GlAccountMapService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    private readonly linkOwners: GlLinkOwnerRegistry,
    @Inject(forwardRef(() => GlConfigChangesService))
    private readonly changes: Pick<GlConfigChangesService, 'route'>,
  ) {}

  listRoles(): Promise<GlAccountRoleDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.roles(tx, scope), READ_ONLY);
  }

  setRoles(body: SetGlAccountRolesBody, key: string): Promise<GlWriteResult<GlAccountRoleDto[]>> {
    return runGlCommand(
      this.db,
      this.caller,
      'gl_account_roles.set',
      key,
      null,
      body,
      (tx, scope, actor) =>
        this.changes.route(tx, scope, actor, { kind: 'roles_set', body }, async () => {
          await this.applyRoles(tx, scope, actor, body);
          return { status: 200, body: await this.roles(tx, scope) };
        }),
    );
  }

  listLinkOwners(): Promise<GlLinkOwnerDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const owners: GlLinkOwnerDto[] = [];
        for (const def of GL_LINK_OWNERS) {
          if (def.ownerType === 'gl_account') continue;
          const source = this.sourceOf(def.ownerType);
          owners.push({
            ownerType: def.ownerType,
            label: def.label,
            purposes: [...def.purposes],
            rows: source ? await source.listRows(tx, scope) : [],
          });
        }
        return owners;
      },
      READ_ONLY,
    );
  }

  listLinks(query: GlAccountLinkListQuery): Promise<GlAccountLinkDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.links(tx, scope, query), READ_ONLY);
  }

  setLinks(body: SetGlAccountLinksBody, key: string): Promise<GlWriteResult<GlAccountLinkDto[]>> {
    return runGlCommand(
      this.db,
      this.caller,
      'gl_account_links.set',
      key,
      null,
      body,
      (tx, scope, actor) =>
        this.changes.route(tx, scope, actor, { kind: 'links_set', body }, async () => {
          await this.applyLinks(tx, scope, actor, body);
          return { status: 200, body: await this.links(tx, scope, {}) };
        }),
    );
  }

  async checkRoles(tx: DbTransaction, scope: TxScope, body: SetGlAccountRolesBody): Promise<void> {
    const assignments = new Map<string, string>();
    for (const entry of body.roles) {
      const assignmentKey = `${entry.roleKey}:${entry.effectiveFrom}`;
      const previous = assignments.get(assignmentKey);
      if (previous !== undefined && previous !== entry.glAccountId) {
        throw new ConflictException({
          code: 'conflict',
          message: 'Choose only one account per role and effective date',
        });
      }
      assignments.set(assignmentKey, entry.glAccountId);
      const def = GL_ACCOUNT_ROLES.find((r) => r.key === entry.roleKey)!;
      const account = await this.account(tx, scope, entry.glAccountId);
      if (account.status !== 'active' || !account.isPostable) throw notPostable(account.code);
      if (
        account.effectiveFrom > entry.effectiveFrom ||
        (account.effectiveTo !== null && account.effectiveTo <= entry.effectiveFrom)
      ) {
        throw new GlAccountError(
          'gl_role_account_not_postable',
          `Account ${account.code} is not active on ${entry.effectiveFrom}`,
        );
      }

      if (account.type !== def.accountType) {
        throw new GlAccountError(
          'gl_role_account_type_mismatch',
          `${def.label} needs a ${def.accountType} account`,
        );
      }
      const [same] = await tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          scoped(scope).where(
            glAccountRoles,
            and(
              eq(glAccountRoles.roleKey, entry.roleKey),
              eq(glAccountRoles.effectiveFrom, entry.effectiveFrom),
            ),
          ),
        );
      if (same && same.glAccountId !== entry.glAccountId) {
        throw new ConflictException({
          code: 'conflict',
          message: `${def.label} already has an account from ${entry.effectiveFrom}`,
        });
      }
    }
  }

  async applyRoles(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: SetGlAccountRolesBody,
  ): Promise<void> {
    await this.checkRoles(tx, scope, body);
    for (const entry of body.roles) {
      await tx
        .insert(glAccountRoles)
        .values({ ...scope, ...entry, createdBy: actor.id })
        // An identical row (same key, date and account) is already there; checkRoles refused a different account.
        .onConflictDoNothing();
    }
    await this.audit.record(tx, {
      action: 'gl.account_roles.set',
      entityType: 'gl_account_roles',
      entityId: scope.organizationId,
      after: body.roles,
    });
  }

  async checkLinks(tx: DbTransaction, scope: TxScope, body: SetGlAccountLinksBody): Promise<void> {
    const rowsOf = new Map<string, GlLinkOwnerRow[]>();
    for (const entry of body.links) {
      const def = GL_LINK_OWNERS.find((o) => o.ownerType === entry.ownerType);
      if (!def || def.ownerType === 'gl_account' || !def.purposes.includes(entry.purpose)) {
        throw new GlAccountError(
          'gl_link_purpose_invalid',
          `${entry.purpose} is not a purpose of ${entry.ownerType}`,
        );
      }
      const source = this.sourceOf(def.ownerType);
      if (!source) {
        throw new GlAccountError(
          'gl_link_purpose_invalid',
          `${def.label} rows cannot be linked yet`,
        );
      }
      if (!rowsOf.has(def.ownerType)) rowsOf.set(def.ownerType, await source.listRows(tx, scope));
      if (!rowsOf.get(def.ownerType)!.some((r) => r.ownerId === entry.ownerId)) {
        throw new NotFoundException({ code: 'not_found', message: 'Owner not found' });
      }
      if (entry.glAccountId !== null) {
        const account = await this.account(tx, scope, entry.glAccountId);
        if (account.status !== 'active' || !account.isPostable) throw notPostable(account.code);
      }
    }
  }

  async applyLinks(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    body: SetGlAccountLinksBody,
  ): Promise<void> {
    await this.checkLinks(tx, scope, body);
    const t = glAccountLinks;
    for (const { ownerType, ownerId, purpose, glAccountId } of body.links) {
      if (glAccountId === null) {
        await tx
          .delete(t)
          .where(
            scoped(scope).where(
              t,
              and(eq(t.ownerType, ownerType), eq(t.ownerId, ownerId), eq(t.purpose, purpose)),
            ),
          );
        continue;
      }
      await tx
        .insert(t)
        .values({ ...scope, ownerType, ownerId, purpose, glAccountId })
        .onConflictDoUpdate({
          target: [t.tenantId, t.organizationId, t.ownerType, t.ownerId, t.purpose],
          set: { glAccountId, version: sql`${t.version} + 1`, updatedAt: new Date() },
        });
    }
    await this.audit.record(tx, {
      action: 'gl.account_links.set',
      entityType: 'gl_account_links',
      entityId: scope.organizationId,
      after: body.links,
    });
  }

  /** Readable owner names for the frozen approval snapshot, using the same scoped sources as the links view. */
  async linkOwnerReferences(
    tx: DbTransaction,
    scope: TxScope,
    body: SetGlAccountLinksBody,
  ): Promise<ReferenceName[]> {
    const names: ReferenceName[] = [];
    for (const ownerType of new Set(body.links.map((link) => link.ownerType))) {
      const ids = new Set(
        body.links.filter((link) => link.ownerType === ownerType).map((link) => link.ownerId),
      );
      const source = this.sourceOf(ownerType);
      for (const row of source ? await source.listRows(tx, scope) : []) {
        if (ids.has(row.ownerId)) names.push({ id: row.ownerId, name: row.label });
      }
    }
    return names;
  }

  // ------------------------------------------------------------------------------------------- helpers

  private sourceOf(ownerType: string) {
    return this.linkOwners.sources().find((s) => s.ownerType === ownerType);
  }

  private async account(tx: DbTransaction, scope: TxScope, id: string) {
    const [account] = await tx
      .select()
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, eq(glAccounts.id, id)));
    if (!account) throw accountNotFound();
    return account;
  }

  private async roles(q: Db | DbTransaction, scope: TxScope): Promise<GlAccountRoleDto[]> {
    const latest = await latestRoles(q, scope);
    const ids = [...new Set([...latest.values()].map((r) => r.glAccountId))];
    const accounts =
      ids.length === 0
        ? []
        : await q
            .select({ id: glAccounts.id, code: glAccounts.code, name: glAccounts.name })
            .from(glAccounts)
            .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, ids)));
    const refOf = new Map(accounts.map((a) => [a.id, a]));
    return GL_ACCOUNT_ROLES.map((def) => {
      const row = latest.get(def.key);
      return {
        roleKey: def.key,
        label: def.label,
        accountType: def.accountType,
        required: def.required,
        account: row ? (refOf.get(row.glAccountId) ?? null) : null,
        effectiveFrom: row?.effectiveFrom ?? null,
      };
    });
  }

  private async links(
    tx: DbTransaction,
    scope: TxScope,
    query: GlAccountLinkListQuery,
  ): Promise<GlAccountLinkDto[]> {
    const t = glAccountLinks;
    const rows = await tx
      .select({
        ownerType: t.ownerType,
        ownerId: t.ownerId,
        purpose: t.purpose,
        account: { id: glAccounts.id, code: glAccounts.code, name: glAccounts.name },
      })
      .from(t)
      .innerJoin(
        glAccounts,
        and(
          eq(glAccounts.id, t.glAccountId),
          eq(glAccounts.tenantId, t.tenantId),
          eq(glAccounts.organizationId, t.organizationId),
        ),
      )
      .where(
        scoped(scope).where(
          t,
          and(
            query.ownerType === undefined ? undefined : eq(t.ownerType, query.ownerType),
            query.ownerId === undefined ? undefined : eq(t.ownerId, query.ownerId),
          ),
        ),
      );
    const labelOf = new Map<string, string>();
    for (const ownerType of new Set(rows.map((r) => r.ownerType))) {
      const source = this.sourceOf(ownerType);
      for (const r of source ? await source.listRows(tx, scope) : []) {
        labelOf.set(`${ownerType}:${r.ownerId}`, r.label);
      }
    }
    return rows
      .map((r) => ({ ...r, ownerLabel: labelOf.get(`${r.ownerType}:${r.ownerId}`) ?? r.ownerId }))
      .sort(
        (a, b) =>
          a.ownerType.localeCompare(b.ownerType) ||
          a.ownerLabel.localeCompare(b.ownerLabel) ||
          a.purpose.localeCompare(b.purpose),
      );
  }
}
