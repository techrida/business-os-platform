import { randomUUID } from 'node:crypto';

import {
  EMPLOYEE_PAYABLE_KINDS,
  type DocumentVersionDto,
  type EmployeePayableDto,
  type EmployeePayableListQuery,
  type EmployeePayoutProofFileBody,
  type PayoutDetailDto,
  type RecordEmployeePayoutBody,
} from '@bos/contracts';
import {
  companyBankAccounts,
  documentVersions,
  documents,
  employees,
  payoutLines,
  payouts,
  scoped,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnsupportedMediaTypeException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { ExpensePayoutPort, type PayoutHandoff } from '../../expenses/handoffs/expense-payout.port';
import { checkHandoffs, needsEmployeeBankAccount } from './employee-payout.rules';
import { PayoutError } from '../payout.errors';
import { PayoutReadService } from '../payout-read.service';
import { redactPayout } from '../payout-redaction';
import { PayoutsService } from '../payouts.service';
import { bankReferenceKey, LIVE_PAYOUT_STATUSES } from '../payout.rules';
import { EmployeePayoutsCaller } from './employee-payouts.caller';
import { EMPLOYEE_PAYOUT_OWNER_TYPE } from './employee-payout-owner.policy';

@Injectable()
export class EmployeePayoutsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeePayoutsCaller,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly notify: NotifyService,
    private readonly handoffs: ExpensePayoutPort,
    private readonly bankAccounts: EmployeeBankAccountsService,
    private readonly payouts: PayoutsService,
    private readonly read: PayoutReadService,
  ) {}

  async list(
    query: EmployeePayableListQuery,
  ): Promise<{ rows: EmployeePayableDto[]; total: number }> {
    const context = this.caller.current();
    this.assertMayPay(context.principal);
    const { scope, actor } = context;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const handoffs = await this.handoffs.listOpenHandoffs(tx, scope, {
          status: ['open', 'picked'],
          kind: query.kind ? [query.kind] : EMPLOYEE_PAYABLE_KINDS,
          ...(query.employeeId === undefined ? {} : { employeeId: query.employeeId }),
        });
        handoffs.sort(
          (a, b) =>
            a.employeeName.localeCompare(b.employeeName) ||
            a.sourceNumber.localeCompare(b.sourceNumber),
        );
        const total = handoffs.length;
        const page = handoffs.slice(query.offset, query.offset + query.limit);
        const bankLast4ByEmployee = new Map<string, string | null>();
        for (const handoff of page) {
          if (handoff.direction !== 'pay_employee' || bankLast4ByEmployee.has(handoff.employeeId)) {
            continue;
          }
          const account = await this.bankAccounts.primaryAccountFor(tx, scope, handoff.employeeId);
          bankLast4ByEmployee.set(handoff.employeeId, account?.last4 ?? null);
        }
        const rows = page.map((handoff): EmployeePayableDto => ({
          handoffId: handoff.id,
          kind: handoff.kind,
          sourceNumber: handoff.sourceNumber,
          employeeId: handoff.employeeId,
          employeeName: handoff.employeeName,
          direction: handoff.direction === 'pay_employee' ? 'pay' : 'collect',
          amountNpr: handoff.amountNpr,
          status: handoff.status,
          payoutId: handoff.financeRefId,
          bankLast4:
            handoff.direction === 'pay_employee'
              ? (bankLast4ByEmployee.get(handoff.employeeId) ?? null)
              : null,
          version: handoff.version,
        }));
        return { rows, total };
      },
      READ_ONLY,
    );
  }

  async record(body: RecordEmployeePayoutBody, idempotencyKey: string): Promise<PayoutDetailDto> {
    const context = this.caller.current();
    this.assertMayPay(context.principal);
    const { scope, actor, principal } = context;
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout.record_employee', key: idempotencyKey, body },
        async () => {
          const sortedIds = [...body.handoffIds].sort((a, b) =>
            a.toLowerCase().localeCompare(b.toLowerCase()),
          );
          const handoffsById = new Map<string, PayoutHandoff>();
          for (const handoffId of sortedIds) {
            const handoff = await this.handoffs.getHandoff(tx, scope, handoffId);
            handoffsById.set(handoff.id.toLowerCase(), handoff);
          }
          const orderedHandoffs = body.handoffIds.map((handoffId) => {
            const handoff = handoffsById.get(handoffId.toLowerCase());
            if (handoff === undefined) {
              throw new Error('Employee payout handoff lookup was incomplete');
            }
            return handoff;
          });
          const { employeeId, direction, amount } = checkHandoffs(orderedHandoffs);

          const [account] = await tx
            .select({ status: companyBankAccounts.status, currency: companyBankAccounts.currency })
            .from(companyBankAccounts)
            .where(
              scoped(scope).where(
                companyBankAccounts,
                eq(companyBankAccounts.id, body.fromBankAccountId),
              ),
            )
            .for('share');
          if (account === undefined || account.status === 'retired') {
            throw new UnprocessableEntityException({
              code: 'BANK_ACCOUNT_INVALID',
              message: 'This bank account is not an active account of your company',
            });
          }
          if (account.currency !== 'NPR') {
            throw new PayoutError(
              'PAYOUT_ACCOUNT_CURRENCY',
              `The paying account holds ${account.currency}, the items are in NPR`,
            );
          }

          let payeeBankLast4: string | null = null;
          if (needsEmployeeBankAccount(direction, body.method)) {
            const employeeAccount = await this.bankAccounts.primaryAccountFor(
              tx,
              scope,
              employeeId,
            );
            if (employeeAccount === null) {
              throw new ConflictException({
                code: 'EMPLOYEE_BANK_ACCOUNT_MISSING',
                message: 'Some employees have no bank account',
                details: { employeeIds: [employeeId] },
              });
            }
            payeeBankLast4 = employeeAccount.last4;
          }
          if (body.bankReference !== undefined) {
            await this.assertReferenceFree(tx, scope, body.fromBankAccountId, body.bankReference);
          }
          if (actor.kind !== 'user') {
            throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
          }

          const payoutId = randomUUID();
          for (const handoff of [...orderedHandoffs].sort((a, b) =>
            a.id.toLowerCase().localeCompare(b.id.toLowerCase()),
          )) {
            await this.handoffs.markPicked(tx, scope, handoff.id, payoutId);
          }

          const [payout] = await tx
            .insert(payouts)
            .values({
              id: payoutId,
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              payeeKind: 'employee',
              vendorId: null,
              employeeId,
              paymentRequestId: null,
              direction,
              method: body.method,
              fromBankAccountId: body.fromBankAccountId,
              payeeBankLast4,
              currency: 'NPR',
              amount,
              paidOn: body.paidOn,
              bankReference: body.bankReference ?? null,
              status: 'recorded',
              recordedBy: actor.id,
              fxRate: null,
              fxSource: null,
              fxDate: null,
            })
            .returning();
          if (payout === undefined) throw new Error('employee payout insert returned no row');

          await tx.insert(payoutLines).values(
            orderedHandoffs.map((handoff, index) => ({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              payoutId: payout.id,
              lineNo: index + 1,
              sourceKind: 'people_handoff' as const,
              paymentRequestLineId: null,
              openItemId: null,
              handoffId: handoff.id,
              amount: handoff.amountNpr,
            })),
          );
          if (body.proofDocumentIds !== undefined) {
            await this.payouts.linkProofs(tx, scope, actor, payout, body.proofDocumentIds);
          }
          await this.audit.record(tx, {
            action: 'payables.payout.recorded',
            entityType: 'payouts',
            entityId: payout.id,
            after: {
              status: 'recorded',
              amount,
              currency: 'NPR',
              payee_kind: 'employee',
              direction,
            },
          });
          await this.notify.notifyRole(tx, 'finance', {
            title: 'A payment is waiting for confirmation',
            body: `Employee payment: NPR ${amount}`,
            link: `/payables/payouts/${payout.id}`,
            dedupeKey: `payout:${payout.id}:recorded`,
          });
          const detail = await this.read.detail(tx, scope, payout.id);
          if (detail === undefined) {
            throw new Error(`employee payout ${payout.id} vanished after insert`);
          }
          return {
            status: 201,
            response: redactPayout(principal, detail, ['people_handoff'])!,
          };
        },
      );
      return done.response;
    });
  }

  async createProofFile(
    body: EmployeePayoutProofFileBody,
    idempotencyKey: string,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const context = this.caller.current();
    this.assertMayPay(context.principal);
    const { scope, actor } = context;
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout.proof_file', key: idempotencyKey, body },
        async () => {
          const [employee] = await tx
            .select({ id: employees.id })
            .from(employees)
            .where(scoped(scope).where(employees, eq(employees.id, body.employeeId)))
            .limit(1);
          if (employee === undefined) {
            throw new NotFoundException({ code: 'not_found', message: 'Employee not found' });
          }
          const open = await this.handoffs.listOpenHandoffs(tx, scope, {
            status: ['open'],
            employeeId: body.employeeId,
          });
          if (open.length === 0) {
            throw new ConflictException({
              code: 'HANDOFF_NOT_OPEN',
              message: 'This item is no longer waiting for payment',
              details: { employeeId: body.employeeId },
            });
          }
          const created = await this.documents.create(tx, {
            ownerType: EMPLOYEE_PAYOUT_OWNER_TYPE,
            ownerId: body.employeeId,
            filename: body.filename,
            declaredMime: body.declaredMime,
            sizeBytes: body.sizeBytes,
          });
          return {
            status: 201,
            response: {
              documentId: created.documentId,
              versionId: created.versionId,
              uploadPath: `/v1/employee-payables/proof-files/${created.documentId}/versions/${created.versionId}/content`,
            },
          };
        },
      );
      return done.response;
    });
  }

  async receiveProofFile(
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const context = this.caller.current();
    this.assertMayPay(context.principal);
    const { scope, actor } = context;
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, documentVersions.tenantId),
              eq(documents.organizationId, documentVersions.organizationId),
              eq(documents.id, documentVersions.documentId),
            ),
          )
          .where(
            and(
              scoped(scope).where(documents, eq(documents.id, documentId)),
              eq(documents.ownerType, EMPLOYEE_PAYOUT_OWNER_TYPE),
              isNull(documents.removedAt),
              eq(documentVersions.id, versionId),
            ),
          )
          .limit(1),
      READ_ONLY,
    );
    if (found.length === 0)
      throw new NotFoundException({ code: 'not_found', message: 'Document not found' });
    if (src.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.documents.receiveContent(versionId, src, contentLength, {
      documentId,
      who: { scope, actor },
    });
  }

  private assertMayPay(principal: Principal | undefined): void {
    const decision = principal ? can(principal, 'expense.read') : undefined;
    if (!decision?.allowed || decision.scope !== 'all') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Your roles do not include employee payments',
      });
    }
  }

  private async assertReferenceFree(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string,
    reference: string,
  ): Promise<void> {
    if (bankReferenceKey(reference) === '') return;
    const accountKey = `bank:${bankAccountId.toLowerCase()}`;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payout_ref:${scope.tenantId}:${accountKey}:`} || ${referenceKeySql(sql`${reference}::text`)}, 0))`,
    );
    const [clash] = await tx
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        and(
          scoped(scope).where(
            payouts,
            and(
              eq(payouts.fromBankAccountId, bankAccountId),
              inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
            ),
          ),
          sql`${payouts.bankReference} IS NOT NULL`,
          sql`${referenceKeySql(sql`${payouts.bankReference}`)} = ${referenceKeySql(sql`${reference}::text`)}`,
        ),
      )
      .limit(1);
    if (clash !== undefined) {
      throw new PayoutError(
        'DUPLICATE_BANK_REFERENCE',
        'Another payment from this account already has this bank reference',
        { payoutId: clash.id },
      );
    }
  }
}

const referenceKeySql = (value: SQL) =>
  sql`lower(btrim(regexp_replace(${value}, '[[:space:]]+', ' ', 'g')))`;
