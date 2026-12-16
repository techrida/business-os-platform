import type {
  BankReconciliationDetailDto,
  BankReconciliationDto,
  BankReconciliationListQuery,
  ExcludeStatementLineBody,
  MatchBody,
  ReopenReconciliationBody,
  StartBankReconciliationBody,
  UnmatchBody,
  VersionBody,
} from '@bos/contracts';
import { bankReconciliations, companyBankAccounts, scoped, users } from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, max, ne, sql } from 'drizzle-orm';

import { ApprovalsService } from '../../approvals/requests.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { reconciliationDto, type BankReconciliationRow } from './bank-reconciliation.rules';
import { BankReconciliationReader } from './bank-reconciliation.reader';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';

export const BANK_RECONCILIATION_ERROR_CODES = {
  RECONCILIATION_OPEN_EXISTS: HttpStatus.CONFLICT,
  RECONCILIATION_DATE_BEFORE_LAST: HttpStatus.CONFLICT,
  MATCH_ITEM_TAKEN: HttpStatus.CONFLICT,
  MATCH_AMOUNT_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  RECONCILIATION_NOT_BALANCED: HttpStatus.CONFLICT,
  RECONCILIATION_LATER_EXISTS: HttpStatus.CONFLICT,
} as const;

export type BankReconciliationErrorCode = keyof typeof BANK_RECONCILIATION_ERROR_CODES;

export class BankReconciliationError extends HttpException {
  constructor(
    readonly code: BankReconciliationErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super(
      { code, message, ...(details ? { details } : {}) },
      BANK_RECONCILIATION_ERROR_CODES[code],
    );
  }
}

export const BANK_RECONCILIATION_AUDIT_ENTITY = 'bank_reconciliations';

type CommandWork<T> = (
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  principal: Principal,
) => Promise<T>;

@Injectable()
export class BankReconciliationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankReconciliationsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    private readonly reader: BankReconciliationReader,
  ) {}

  async list(query: BankReconciliationListQuery): Promise<{
    rows: BankReconciliationDto[];
    total: number;
  }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rec = bankReconciliations;
        const account = companyBankAccounts;
        const filters = [
          query.bankAccountId === undefined
            ? undefined
            : eq(rec.bankAccountId, query.bankAccountId),
          query.status === undefined ? undefined : eq(rec.status, query.status),
          can(principal, 'payroll.payout.read').allowed
            ? undefined
            : eq(account.isPayrollAccount, false),
        ].filter((filter): filter is NonNullable<typeof filter> => filter !== undefined);
        const where = and(scoped(scope).where(rec), ...filters);
        const accountJoin = and(
          eq(account.tenantId, rec.tenantId),
          eq(account.organizationId, rec.organizationId),
          eq(account.id, rec.bankAccountId),
        );
        const userJoin = and(eq(users.tenantId, rec.tenantId), eq(users.id, rec.preparedBy));
        const rows = await tx
          .select({
            row: rec,
            bankAccountName: account.name,
            preparedByName: users.displayName,
            preparedByEmail: users.email,
          })
          .from(rec)
          .innerJoin(account, accountJoin)
          .innerJoin(users, userJoin)
          .where(where)
          .orderBy(desc(rec.asOfDate), desc(rec.createdAt), desc(rec.id))
          .limit(query.limit)
          .offset(query.offset);
        const [count] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(rec)
          .innerJoin(account, accountJoin)
          .where(where);
        return {
          rows: await Promise.all(
            rows.map(async ({ row, bankAccountName, preparedByName, preparedByEmail }) => {
              const difference =
                row.status === 'approved' && row.snapshot !== null
                  ? (row.snapshot as { difference: string }).difference
                  : (await this.reader.difference(tx, scope, row)).difference;
              return reconciliationDto(row, {
                bankAccountName,
                preparedByName: preparedByName ?? preparedByEmail ?? 'Unknown person',
                difference,
              });
            }),
          ),
          total: count?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<BankReconciliationDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rec = await this.reconciliation(tx, scope, id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        return this.reader.detail(tx, scope, principal, rec);
      },
      READ_ONLY,
    );
  }

  async start(
    body: StartBankReconciliationBody,
    key: string,
  ): Promise<BankReconciliationDetailDto> {
    try {
      return await this.command(
        'bank.reconciliation.start',
        key,
        null,
        body,
        201,
        async (tx, scope, actor, principal) => {
          const account = await this.reader.account(tx, scope, body.bankAccountId);
          if (account === undefined || account.status !== 'active') {
            throw this.notFound('Bank account not found');
          }
          this.assertPayrollAccess(principal, account, 'Bank account not found');
          const [open] = await tx
            .select({ id: bankReconciliations.id })
            .from(bankReconciliations)
            .where(
              scoped(scope).where(
                bankReconciliations,
                and(
                  eq(bankReconciliations.bankAccountId, account.id),
                  ne(bankReconciliations.status, 'approved'),
                ),
              ),
            )
            .limit(1);
          if (open !== undefined) {
            throw new BankReconciliationError(
              'RECONCILIATION_OPEN_EXISTS',
              'This account already has a reconciliation in progress',
              { reconciliationId: open.id },
            );
          }
          const [latest] = await tx
            .select({ asOfDate: max(bankReconciliations.asOfDate) })
            .from(bankReconciliations)
            .where(
              scoped(scope).where(
                bankReconciliations,
                and(
                  eq(bankReconciliations.bankAccountId, account.id),
                  eq(bankReconciliations.status, 'approved'),
                ),
              ),
            );
          if (
            latest?.asOfDate !== null &&
            latest?.asOfDate !== undefined &&
            body.asOfDate <= latest.asOfDate
          ) {
            throw new BankReconciliationError(
              'RECONCILIATION_DATE_BEFORE_LAST',
              `The last reconciliation of this account is dated ${latest.asOfDate}; choose a later date`,
            );
          }
          const bookBalance = await this.reader.bookBalance(
            tx,
            scope,
            account.glAccountId,
            account.currency,
            body.asOfDate,
          );
          const statementBalance = new Dec(body.statementBalance).toFixed(2);
          const [row] = await tx
            .insert(bankReconciliations)
            .values({
              ...scope,
              bankAccountId: account.id,
              asOfDate: body.asOfDate,
              statementBalance,
              bookBalance,
              preparedBy: actor.id,
            })
            .returning();
          if (row === undefined) throw new Error('Reconciliation was not inserted');
          await this.audit.record(tx, {
            action: 'bank.reconciliation.started',
            entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
            entityId: row.id,
            after: {
              bankAccountId: account.id,
              asOfDate: row.asOfDate,
              statementBalance,
              bookBalance,
            },
          });
          return this.reader.detail(tx, scope, principal, row);
        },
      );
    } catch (error) {
      const pg = error as {
        cause?: { code?: string; constraint?: string };
        code?: string;
        constraint?: string;
      };
      if (
        (pg.cause?.code ?? pg.code) === '23505' &&
        (pg.cause?.constraint ?? pg.constraint) ===
          'bank_reconciliations_tenant_org_account_open_unique'
      ) {
        throw new BankReconciliationError(
          'RECONCILIATION_OPEN_EXISTS',
          'This account already has a reconciliation in progress',
        );
      }
      throw error;
    }
  }

  match(_id: string, _body: MatchBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  unmatch(_id: string, _body: UnmatchBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  exclude(
    _id: string,
    _body: ExcludeStatementLineBody,
    _key: string,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  submit(_id: string, _body: VersionBody, _key: string): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  reopen(
    _id: string,
    _body: ReopenReconciliationBody,
    _key: string,
  ): Promise<BankReconciliationDetailDto> {
    throw new Error('not implemented');
  }

  applyApproved(_tx: DbTransaction, _reconciliationId: string): Promise<void> {
    throw new Error('not implemented');
  }

  markReturned(_tx: DbTransaction, _reconciliationId: string): Promise<void> {
    throw new Error('not implemented');
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: CommandWork<T>,
  ): Promise<T> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor, principal) }),
      );
      return result.response;
    });
  }

  private async reconciliation(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<BankReconciliationRow> {
    const [row] = await tx
      .select()
      .from(bankReconciliations)
      .where(scoped(scope).where(bankReconciliations, eq(bankReconciliations.id, id)))
      .limit(1);
    if (row === undefined) throw this.notFound('Reconciliation not found');
    return row;
  }

  private assertPayrollAccess(
    principal: Principal | undefined,
    account: { isPayrollAccount: boolean } | undefined,
    notFoundMessage: 'Reconciliation not found' | 'Bank account not found',
  ): void {
    if (
      account?.isPayrollAccount === true &&
      !(principal !== undefined && can(principal, 'payroll.payout.read').allowed)
    ) {
      throw this.notFound(notFoundMessage);
    }
  }

  private notFound(message: string): NotFoundException {
    return new NotFoundException({ code: 'not_found', message });
  }
}
