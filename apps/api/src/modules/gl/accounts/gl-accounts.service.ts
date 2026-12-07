// The chart of accounts of one entity (P7 unit F04): list, add, change, retire, and load the default chart. Each
// write goes through GlConfigChangesService.route: applied at once in setup, stored for approval from trial on.
// Account writers run on the eager withTx, so the tenant audit chain lock comes before any gl_accounts row lock
// (F03's lock order; a posting takes the same lock first).
import {
  GL_ACCOUNT_ROLE_KEYS,
  type CreateGlAccountBody,
  type GlAccountDto,
  type GlAccountListQuery,
  type GlAccountRoleKey,
  type GlConfigChangePayload,
  type LoadChartTemplateBody,
  type RetireGlAccountBody,
  type UpdateGlAccountBody,
} from '@bos/contracts';
import {
  companyBankAccounts,
  expenseAccounts,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  glBooks,
  journalLines,
  scoped,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { kathmanduDateString } from '@bos/locale';
import Decimal from 'decimal.js';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';
import { DEFAULT_CHART } from './default-chart';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsCaller } from './gl-accounts.caller';
import {
  ancestorIds,
  balanceOf,
  DEFAULT_CHART_EFFECTIVE_FROM,
  depthOf,
  glAccountDto,
  normalSideOf,
  type GlAccountRow,
} from './gl-accounts.rules';
import {
  GlConfigChangesService,
  runGlCommand,
  type GlWriteResult,
} from './gl-config-changes.service';

export const GL_ACCOUNT_ERROR_CODES = {
  gl_account_code_taken: HttpStatus.CONFLICT,
  gl_account_has_lines: HttpStatus.CONFLICT,
  gl_account_in_use: HttpStatus.CONFLICT,
  gl_chart_not_empty: HttpStatus.CONFLICT,
  gl_account_parent_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_role_account_type_mismatch: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_role_account_not_postable: HttpStatus.UNPROCESSABLE_ENTITY,
  gl_link_purpose_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlAccountErrorCode = keyof typeof GL_ACCOUNT_ERROR_CODES;

export class GlAccountError extends HttpException {
  constructor(
    readonly code: GlAccountErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_ACCOUNT_ERROR_CODES[code]);
  }
}

type Q = Db | DbTransaction;

const MAX_BANK_ACCOUNTS = 80;
const MAX_EXPENSE_ACCOUNTS = 800;

const accountNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Account not found' });
const accountChanged = () =>
  new ConflictException({ code: 'conflict', message: 'This account changed since you opened it' });
const parentInvalid = (type: string) =>
  new GlAccountError(
    'gl_account_parent_invalid',
    `The parent must be a non-postable ${type} account`,
  );
export const notPostable = (code: string) =>
  new GlAccountError('gl_role_account_not_postable', `Account ${code} is not postable`);

/** The latest gl_account_roles row of each role key, including a scheduled assignment. */
export async function latestRoles(
  q: Q,
  scope: TxScope,
): Promise<Map<string, { glAccountId: string; effectiveFrom: string }>> {
  const t = glAccountRoles;
  const rows = await q
    .selectDistinctOn([t.roleKey], {
      roleKey: t.roleKey,
      glAccountId: t.glAccountId,
      effectiveFrom: t.effectiveFrom,
    })
    .from(t)
    .where(scoped(scope).where(t))
    .orderBy(t.roleKey, desc(t.effectiveFrom));
  return new Map(rows.map((r) => [r.roleKey, r]));
}

/** Maps a race that still reaches the database to the error the check would have answered. */
function mapPgError(error: unknown): unknown {
  let e: unknown = error;
  for (let depth = 0; depth < 4 && typeof e === 'object' && e !== null; depth += 1) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      if (code === '23505' && constraint === 'gl_accounts_tenant_org_code_unique') {
        return new GlAccountError('gl_account_code_taken', 'This account code is already used');
      }
      if (code === '23514' && constraint === 'gl_accounts_frozen') {
        return new GlAccountError(
          'gl_account_has_lines',
          'This account already has journal lines, so it cannot change whether it is postable or a control account',
        );
      }
      if (code === '23514' && constraint === 'gl_accounts_parent_not_postable') {
        return new GlAccountError(
          'gl_account_parent_invalid',
          'The parent must be a non-postable account',
        );
      }
      return error;
    }
    e = cause;
  }
  return error;
}

@Injectable()
export class GlAccountsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlAccountsCaller,
    private readonly audit: AuditService,
    // Explicit forwardRef tokens resolve these cycles; structural types avoid eager constructor metadata.
    @Inject(forwardRef(() => GlConfigChangesService))
    private readonly changes: Pick<GlConfigChangesService, 'route'>,
    private readonly linkOwners: GlLinkOwnerRegistry,
    @Inject(forwardRef(() => GlAccountMapService))
    private readonly map: Pick<GlAccountMapService, 'checkRoles' | 'checkLinks'>,
  ) {}

  /** Every account of the entity in tree order, filtered in memory. The GET only reads. */
  async list(query: GlAccountListQuery): Promise<GlAccountDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => this.filterAccounts(await this.dtos(tx, scope), query),
      READ_ONLY,
    );
  }

  /** Audited chart export (R-97): the rows and their audit entry are in the same write transaction. */
  async export(query: GlAccountListQuery): Promise<GlAccountDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const rows = this.filterAccounts(await this.dtos(tx, scope), query);
      await this.audit.record(tx, {
        action: 'gl.account.exported',
        entityType: 'gl_accounts',
        entityId: scope.organizationId,
        meta: { rows: rows.length },
      });
      return rows;
    });
  }

  private filterAccounts(all: GlAccountDto[], query: GlAccountListQuery): GlAccountDto[] {
    const q = query.q?.toLowerCase();
    return all.filter(
      (a) =>
        (query.type === undefined || a.type === query.type) &&
        (query.status === undefined || a.status === query.status) &&
        (query.postable === undefined || a.isPostable === (query.postable === 'true')) &&
        (q === undefined || a.code.toLowerCase().includes(q) || a.name.toLowerCase().includes(q)),
    );
  }

  create(body: CreateGlAccountBody, key: string): Promise<GlWriteResult<GlAccountDto>> {
    return this.command('gl_account.create', key, null, body, (tx, scope, actor) =>
      this.changes.route(tx, scope, actor, { kind: 'account_create', body }, async () => {
        const id = await this.applyCreate(tx, scope, actor, body);
        return { status: 201, body: await this.one(tx, scope, id) };
      }),
    );
  }

  update(id: string, body: UpdateGlAccountBody, key: string): Promise<GlWriteResult<GlAccountDto>> {
    return this.command('gl_account.update', key, id, body, (tx, scope, actor) =>
      this.changes.route(
        tx,
        scope,
        actor,
        { kind: 'account_update', accountId: id, body },
        async () => {
          await this.applyUpdate(tx, scope, actor, id, body);
          return { status: 200, body: await this.one(tx, scope, id) };
        },
      ),
    );
  }

  retire(id: string, body: RetireGlAccountBody, key: string): Promise<GlWriteResult<GlAccountDto>> {
    return this.command('gl_account.retire', key, id, body, (tx, scope, actor) =>
      this.changes.route(
        tx,
        scope,
        actor,
        { kind: 'account_retire', accountId: id, body },
        async () => {
          await this.applyRetire(tx, scope, actor, id, body);
          return { status: 200, body: await this.one(tx, scope, id) };
        },
      ),
    );
  }

  loadTemplate(body: LoadChartTemplateBody, key: string): Promise<GlWriteResult<GlAccountDto[]>> {
    return this.command('gl_account.template', key, null, body, (tx, scope, actor) =>
      this.changes.route(tx, scope, actor, { kind: 'template_load', body }, async () => {
        await this.applyTemplate(tx, scope, actor);
        return { status: 201, body: await this.dtos(tx, scope) };
      }),
    );
  }

  /** The checks the apply of `payload` runs, writing nothing (a change from trial on is checked before it is stored). */
  async validate(tx: DbTransaction, scope: TxScope, payload: GlConfigChangePayload): Promise<void> {
    switch (payload.kind) {
      case 'account_create':
        await this.checkCreate(tx, scope, payload.body);
        return;
      case 'account_update':
        await this.checkUpdate(tx, scope, payload.accountId, payload.body);
        return;
      case 'account_retire':
        await this.checkRetire(tx, scope, payload.accountId, payload.body);
        return;
      case 'template_load':
        await this.checkTemplate(tx, scope);
        return;
      case 'roles_set':
        await this.map.checkRoles(tx, scope, payload.body);
        return;
      case 'links_set':
        await this.map.checkLinks(tx, scope, payload.body);
        return;
    }
  }

  async applyCreate(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    body: CreateGlAccountBody,
    isExample = false,
  ): Promise<string> {
    await this.checkCreate(tx, scope, body);
    const [row] = await tx
      .insert(glAccounts)
      .values({
        ...scope,
        code: body.code,
        name: body.name,
        type: body.type,
        parentId: body.parentId,
        isPostable: body.isPostable,
        isControl: body.isControl,
        normalSide: normalSideOf(body.type),
        currency: body.currency,
        cashFlowTag: body.cashFlowTag,
        effectiveFrom: body.effectiveFrom,
        isExample,
      })
      .returning();
    await this.audit.record(tx, {
      action: 'gl.account.created',
      entityType: 'gl_accounts',
      entityId: row!.id,
      after: {
        code: row!.code,
        name: row!.name,
        type: row!.type,
        parentId: row!.parentId,
        isPostable: row!.isPostable,
        isControl: row!.isControl,
      },
    });
    return row!.id;
  }

  async applyUpdate(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    id: string,
    body: UpdateGlAccountBody,
  ): Promise<void> {
    const row = await this.checkUpdate(tx, scope, id, body);
    const changed = Object.fromEntries(
      Object.entries(body.account).filter(([, value]) => value !== undefined),
    ) as Partial<GlAccountRow>;
    const before = Object.fromEntries(
      Object.keys(changed).map((field) => [field, row[field as keyof GlAccountRow]]),
    );
    await tx
      .update(glAccounts)
      .set({ ...changed, version: row.version + 1, updatedAt: new Date() })
      .where(scoped(scope).where(glAccounts, eq(glAccounts.id, id)));
    await this.audit.record(tx, {
      action: 'gl.account.updated',
      entityType: 'gl_accounts',
      entityId: id,
      before,
      after: changed,
    });
  }

  async applyRetire(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    id: string,
    body: RetireGlAccountBody,
  ): Promise<void> {
    const row = await this.checkRetire(tx, scope, id, body);
    const now = new Date();
    await tx
      .update(glAccounts)
      .set({
        status: 'retired',
        retiredAt: now,
        effectiveTo: body.effectiveTo,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(scoped(scope).where(glAccounts, eq(glAccounts.id, id)));
    await this.audit.record(tx, {
      action: 'gl.account.retired',
      entityType: 'gl_accounts',
      entityId: id,
      before: { status: row.status, effectiveTo: row.effectiveTo },
      after: { status: 'retired', effectiveTo: body.effectiveTo },
    });
  }

  /** The default chart, a postable account and a link per active bank and expense account, and the roles. */
  async applyTemplate(tx: DbTransaction, scope: TxScope, actor: Actor): Promise<void> {
    await this.checkTemplate(tx, scope);
    const idOf = new Map<string, string>();
    const insert = async (row: {
      code: string;
      name: string;
      type: GlAccountRow['type'];
      parentCode: string | null;
      isPostable: boolean;
      isControl: boolean;
      currency: string | null;
      cashFlowTag: GlAccountRow['cashFlowTag'];
    }): Promise<string> => {
      const [inserted] = await tx
        .insert(glAccounts)
        .values({
          ...scope,
          code: row.code,
          name: row.name,
          type: row.type,
          parentId: row.parentCode === null ? null : idOf.get(row.parentCode)!,
          isPostable: row.isPostable,
          isControl: row.isControl,
          normalSide: normalSideOf(row.type),
          currency: row.currency,
          cashFlowTag: row.cashFlowTag,
          effectiveFrom: DEFAULT_CHART_EFFECTIVE_FROM,
          isExample: true,
        })
        .returning({ id: glAccounts.id });
      idOf.set(row.code, inserted!.id);
      return inserted!.id;
    };
    for (const row of DEFAULT_CHART) await insert({ ...row, currency: null });

    const banks = await tx
      .select({
        id: companyBankAccounts.id,
        name: companyBankAccounts.name,
        currency: companyBankAccounts.currency,
      })
      .from(companyBankAccounts)
      .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.status, 'active')))
      .orderBy(asc(companyBankAccounts.name), asc(companyBankAccounts.id))
      .limit(MAX_BANK_ACCOUNTS);
    const expenses = await tx
      .select({ id: expenseAccounts.id, code: expenseAccounts.code, name: expenseAccounts.name })
      .from(expenseAccounts)
      .where(scoped(scope).where(expenseAccounts, eq(expenseAccounts.status, 'active')))
      .orderBy(sql`lower(${expenseAccounts.code})`, asc(expenseAccounts.id))
      .limit(MAX_EXPENSE_ACCOUNTS);
    const links: { ownerType: string; ownerId: string; purpose: string; glAccountId: string }[] =
      [];
    for (const [i, bank] of banks.entries()) {
      const glAccountId = await insert({
        code: String(1010 + i),
        name: bank.name,
        type: 'asset',
        parentCode: '1000',
        isPostable: true,
        isControl: false,
        currency: bank.currency === 'NPR' ? null : bank.currency,
        cashFlowTag: 'cash',
      });
      links.push({
        ownerType: 'company_bank_account',
        ownerId: bank.id,
        purpose: 'bank',
        glAccountId,
      });
    }
    for (const [i, expense] of expenses.entries()) {
      const glAccountId = await insert({
        code: String(6100 + i),
        name: `${expense.code} ${expense.name}`,
        type: 'expense',
        parentCode: '6000',
        isPostable: true,
        isControl: false,
        currency: null,
        cashFlowTag: 'operating',
      });
      links.push({
        ownerType: 'expense_account',
        ownerId: expense.id,
        purpose: 'expense',
        glAccountId,
      });
    }
    if (links.length > 0) {
      await tx.insert(glAccountLinks).values(links.map((link) => ({ ...scope, ...link })));
    }
    const roles = DEFAULT_CHART.flatMap((row) =>
      row.role === null
        ? []
        : [
            {
              ...scope,
              roleKey: row.role,
              glAccountId: idOf.get(row.code)!,
              effectiveFrom: DEFAULT_CHART_EFFECTIVE_FROM,
              createdBy: actor.id,
            },
          ],
    );
    await tx.insert(glAccountRoles).values(roles);
    await this.audit.record(tx, {
      action: 'gl.account.template_loaded',
      entityType: 'gl_accounts',
      entityId: scope.organizationId,
      meta: { accounts: idOf.size, links: links.length, roles: roles.length },
    });
  }

  /** The accounts of the entity as DTOs, in code order; `ids` keeps only those. */
  async dtos(q: Q, scope: TxScope, ids?: readonly string[]): Promise<GlAccountDto[]> {
    const rows = await q
      .select()
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts))
      .orderBy(sql`lower(${glAccounts.code})`, asc(glAccounts.id));
    const [books] = await q
      .select({ generation: glBooks.currentGeneration })
      .from(glBooks)
      .where(scoped(scope).where(glBooks));
    const sums = await q
      .select({
        id: journalLines.glAccountId,
        debit: sql<string>`coalesce(sum(${journalLines.debitNpr}), 0)::text`,
        credit: sql<string>`coalesce(sum(${journalLines.creditNpr}), 0)::text`,
      })
      .from(journalLines)
      .where(scoped(scope).where(journalLines, eq(journalLines.generation, books?.generation ?? 0)))
      .groupBy(journalLines.glAccountId);
    const used = await q
      .selectDistinct({ id: journalLines.glAccountId })
      .from(journalLines)
      .where(scoped(scope).where(journalLines));
    const roleRows = await latestRoles(q, scope);

    const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
    const sumOf = new Map(sums.map((s) => [s.id, s]));
    const withLines = new Set(used.map((u) => u.id));
    const own = new Map(
      rows.map((r) => {
        const s = sumOf.get(r.id);
        return [r.id, new Decimal(balanceOf(r.type, s?.debit ?? '0', s?.credit ?? '0'))];
      }),
    );
    // A parent shows the sum of its descendants: add each account's own balance to every ancestor.
    const total = new Map(rows.map((r) => [r.id, own.get(r.id)!]));
    for (const r of rows) {
      for (const parent of ancestorIds(r.id, parentOf)) {
        total.set(parent, (total.get(parent) ?? new Decimal(0)).plus(own.get(r.id)!));
      }
    }
    const rolesOf = (id: string): GlAccountRoleKey[] =>
      GL_ACCOUNT_ROLE_KEYS.filter((k) => roleRows.get(k)?.glAccountId === id);

    const keep = ids === undefined ? undefined : new Set(ids);
    return rows
      .filter((r) => keep === undefined || keep.has(r.id))
      .map((r) =>
        glAccountDto(r, {
          depth: depthOf(r.id, parentOf),
          hasLines: withLines.has(r.id),
          roles: rolesOf(r.id),
          balanceNpr: total.get(r.id)!.toFixed(2),
        }),
      );
  }

  // ------------------------------------------------------------------------------------------- checks

  private async checkCreate(
    tx: DbTransaction,
    scope: TxScope,
    body: CreateGlAccountBody,
  ): Promise<void> {
    const [taken] = await tx
      .select({ id: glAccounts.id })
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, sql`lower(${glAccounts.code}) = lower(${body.code})`));
    if (taken)
      throw new GlAccountError(
        'gl_account_code_taken',
        `Account code ${body.code} is already used`,
      );
    if (body.parentId !== null) await this.checkParent(tx, scope, body.parentId, body.type);
  }

  /** The parent exists in the entity, is active, a heading (not postable) and of the account's type. */
  private async checkParent(
    tx: DbTransaction,
    scope: TxScope,
    parentId: string,
    type: string,
  ): Promise<void> {
    const [parent] = await tx
      .select()
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, eq(glAccounts.id, parentId)));
    if (!parent || parent.status !== 'active' || parent.isPostable || parent.type !== type) {
      throw parentInvalid(type);
    }
  }

  private async checkUpdate(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    body: UpdateGlAccountBody,
  ): Promise<GlAccountRow> {
    const row = await this.lock(tx, scope, id);
    if (row.version !== body.expectedVersion) throw accountChanged();
    const a = body.account;
    if (a.parentId !== undefined && a.parentId !== null) {
      if (a.parentId === id || (await this.isDescendant(tx, scope, a.parentId, id))) {
        throw new GlAccountError('gl_account_parent_invalid', 'An account cannot sit under itself');
      }
      await this.checkParent(tx, scope, a.parentId, row.type);
    }
    const postableChanges = a.isPostable !== undefined && a.isPostable !== row.isPostable;
    const controlChanges = a.isControl !== undefined && a.isControl !== row.isControl;
    if ((postableChanges || controlChanges) && (await this.hasLines(tx, scope, id))) {
      throw new GlAccountError(
        'gl_account_has_lines',
        'This account already has journal lines, so it cannot change whether it is postable or a control account',
      );
    }
    if (a.isPostable === true && !row.isPostable && (await this.hasChild(tx, scope, id, false))) {
      throw new GlAccountError(
        'gl_account_parent_invalid',
        'An account with child accounts cannot be postable',
      );
    }
    if (a.isPostable === false && (await this.inUse(tx, scope, id)) !== null) {
      throw notPostable(row.code);
    }
    const isPostable = a.isPostable ?? row.isPostable;
    const isControl = a.isControl ?? row.isControl;
    if (isControl && !isPostable) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'A control account must be postable',
      });
    }
    return row;
  }

  private async checkRetire(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    body: RetireGlAccountBody,
  ): Promise<GlAccountRow> {
    const row = await this.lock(tx, scope, id);
    if (row.version !== body.expectedVersion) throw accountChanged();
    if (row.status === 'retired') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: 'This account is already retired',
      });
    }
    if (body.effectiveTo <= row.effectiveFrom) {
      throw new BadRequestException({
        code: 'bad_request',
        message: "The end date must be after the account's start date",
      });
    }
    const use =
      (await this.inUse(tx, scope, id)) ??
      ((await this.hasChild(tx, scope, id, true)) ? 'a child account' : null);
    if (use !== null) {
      throw new GlAccountError('gl_account_in_use', `Account ${row.code} is still used by ${use}`);
    }
    return row;
  }

  private async checkTemplate(tx: DbTransaction, scope: TxScope): Promise<void> {
    const [any] = await tx
      .select({ id: glAccounts.id })
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts))
      .limit(1);
    if (any) throw new GlAccountError('gl_chart_not_empty', 'The chart already has accounts');
  }

  // ------------------------------------------------------------------------------------------- helpers

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<GlWriteResult<T>>,
  ): Promise<GlWriteResult<T>> {
    return runGlCommand(this.db, this.caller, command, key, id, body, async (tx, scope, actor) => {
      try {
        return await work(tx, scope, actor);
      } catch (error) {
        throw mapPgError(error);
      }
    });
  }

  private async one(tx: DbTransaction, scope: TxScope, id: string): Promise<GlAccountDto> {
    const [dto] = await this.dtos(tx, scope, [id]);
    if (dto === undefined) throw accountNotFound();
    return dto;
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string): Promise<GlAccountRow> {
    const [row] = await tx
      .select()
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, eq(glAccounts.id, id)))
      .for('update');
    if (!row) throw accountNotFound();
    return row;
  }

  /** True when `candidate` sits somewhere under `id` (walks up from the candidate). */
  private async isDescendant(
    tx: DbTransaction,
    scope: TxScope,
    candidate: string,
    id: string,
  ): Promise<boolean> {
    const rows = await tx
      .select({ id: glAccounts.id, parentId: glAccounts.parentId })
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts));
    const parentOf = new Map(rows.map((r) => [r.id, r.parentId]));
    try {
      return ancestorIds(candidate, parentOf).includes(id);
    } catch {
      throw new GlAccountError(
        'gl_account_parent_invalid',
        'The parent hierarchy contains a cycle',
      );
    }
  }

  private async hasLines(tx: DbTransaction, scope: TxScope, id: string): Promise<boolean> {
    const [line] = await tx
      .select({ id: journalLines.id })
      .from(journalLines)
      .where(scoped(scope).where(journalLines, eq(journalLines.glAccountId, id)))
      .limit(1);
    return line !== undefined;
  }

  /** A child account of `id`; with `activeOnly` only an active one counts. */
  private async hasChild(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    activeOnly: boolean,
  ): Promise<boolean> {
    const [child] = await tx
      .select({ id: glAccounts.id })
      .from(glAccounts)
      .where(
        scoped(scope).where(
          glAccounts,
          activeOnly
            ? and(eq(glAccounts.parentId, id), ne(glAccounts.status, 'retired'))
            : eq(glAccounts.parentId, id),
        ),
      )
      .limit(1);
    return child !== undefined;
  }

  /** Every scheduled role and the row effective today still use their accounts (R-94).
   * Retirement changes status immediately, so a future effectiveTo does not make those accounts safe to retire.
   * Older assignments remain for history but no longer prevent retirement.
   */
  private async inUse(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null> {
    const t = glAccountRoles;
    const roles = await tx
      .select({ roleKey: t.roleKey, glAccountId: t.glAccountId, effectiveFrom: t.effectiveFrom })
      .from(t)
      .where(scoped(scope).where(t))
      .orderBy(t.roleKey, desc(t.effectiveFrom));
    const today = kathmanduDateString(new Date());
    const currentSeen = new Set<string>();
    for (const role of roles) {
      if (currentSeen.has(role.roleKey)) continue;
      if (role.glAccountId === id) return 'an account role';
      if (role.effectiveFrom <= today) currentSeen.add(role.roleKey);
    }
    const [link] = await tx
      .select({ id: glAccountLinks.id })
      .from(glAccountLinks)
      .where(scoped(scope).where(glAccountLinks, eq(glAccountLinks.glAccountId, id)))
      .limit(1);
    return link === undefined ? null : 'a link';
  }
}
