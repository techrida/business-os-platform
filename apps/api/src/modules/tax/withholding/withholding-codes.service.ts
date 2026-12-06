// WithholdingCodesService (P7 unit F20): the withholding (TDS) codes of a tenant. Serves:
// - "tax rates not hard-coded" (US-607): Finance adds, changes and retires codes without a developer;
// - "periods never overlap": the SQL EXCLUDE withholding_codes_no_overlap refuses an overlap (409
//   withholding_code_taken);
// - "a document keeps its rate": once a bill, bill line or receipt names a period, its rate, applies-to and start date
//   are fixed (409 withholding_code_in_use); retire it and add a new period;
// - "tenants never see each other": withholding_codes is tenant-level (no organization_id), so every query filters
//   tenant_id, never scoped(scope); documents of every entity of the tenant count as uses.
import type {
  CreateWithholdingCodeBody,
  Permission,
  UpdateWithholdingCodeBody,
  VersionBody,
  WithholdingCode,
  WithholdingCodeDto,
} from '@bos/contracts';
import { payments, vendorBillLines, vendorBills, withholdingCodes } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { WithholdingCodesCaller } from './withholding-codes.caller';

export const WITHHOLDING_ERROR_CODES = {
  withholding_code_taken: HttpStatus.CONFLICT,
  withholding_code_in_use: HttpStatus.CONFLICT,
} as const;
export type WithholdingErrorCode = keyof typeof WITHHOLDING_ERROR_CODES;

/** A withholding code refusal. The body is `{ code, message, details }` like LedgerError. */
export class WithholdingError extends HttpException {
  constructor(
    readonly code: WithholdingErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, WITHHOLDING_ERROR_CODES[code]);
  }
}

/** Any one of these lets a caller read the withholding (TDS) codes: bill entry, and the Tax settings page. */
const WITHHOLDING_CODE_READERS: readonly Permission[] = [
  'payables.bill.enter',
  'settings.finance.write',
];

type WithholdingCodeRow = typeof withholdingCodes.$inferSelect;

const START_IN_PAST = 'The start date must be today or later.';
const STALE = 'That code changed since you opened it. Reload the page.';

@Injectable()
export class WithholdingCodesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: WithholdingCodesCaller,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
  ) {}

  /** Current payable codes (payable or both, in force today), by code: the answer bill entry has always had. */
  async listCurrent(): Promise<WithholdingCode[]> {
    const caller = principal();
    if (caller.orgKind !== 'staff') {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden' });
    }
    this.assertAnyOf(WITHHOLDING_CODE_READERS);
    const day = this.today();
    return this.db
      .select({
        id: withholdingCodes.id,
        code: withholdingCodes.code,
        name: withholdingCodes.name,
        rateBp: withholdingCodes.rateBp,
        effectiveFrom: withholdingCodes.effectiveFrom,
        effectiveTo: withholdingCodes.effectiveTo,
      })
      .from(withholdingCodes)
      .where(
        and(
          eq(withholdingCodes.tenantId, this.caller.current().scope.tenantId),
          inArray(withholdingCodes.appliesTo, ['payable', 'both']),
          lte(withholdingCodes.effectiveFrom, day),
          or(isNull(withholdingCodes.effectiveTo), gt(withholdingCodes.effectiveTo, day)),
        ),
      )
      .orderBy(asc(withholdingCodes.code));
  }

  /** Every period of the tenant, by code then start date, with its example and in-use flags. */
  listAll(): Promise<WithholdingCodeDto[]> {
    throw new Error('not implemented');
  }

  create(body: CreateWithholdingCodeBody, key: string): Promise<WithholdingCodeDto> {
    throw new Error('not implemented');
  }

  update(id: string, body: UpdateWithholdingCodeBody, key: string): Promise<WithholdingCodeDto> {
    throw new Error('not implemented');
  }

  retire(id: string, body: VersionBody, key: string): Promise<WithholdingCodeDto> {
    throw new Error('not implemented');
  }

  /** Today in Asia/Kathmandu. protected so a test can pin it. */
  protected today(): string {
    return kathmanduDay(new Date());
  }

  /** One write: transaction, and the Idempotency-Key replay keyed to the entity and the row. The @Can guard has run. */
  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope) }),
      );
      return done.response;
    });
  }

  /** Returns when the caller holds one of `actions`; else rethrows the refusal of the last one tried (403 forbidden). */
  private assertAnyOf(actions: readonly Permission[]): void {
    let refusal: unknown = new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
    for (const action of actions) {
      try {
        this.authz.assert(action);
        return;
      } catch (error) {
        refusal = error;
      }
    }
    throw refusal;
  }
}

/** The row by tenant and id, locked; 404 when absent, 409 when the caller saw another version. */
async function lockRow(
  tx: DbTransaction,
  tenantId: string,
  id: string,
  expectedVersion: number,
): Promise<WithholdingCodeRow> {
  const [row] = await tx
    .select()
    .from(withholdingCodes)
    .where(and(eq(withholdingCodes.tenantId, tenantId), eq(withholdingCodes.id, id)))
    .for('update');
  if (!row) throw new NotFoundException({ code: 'not_found', message: 'Withholding code not found' });
  if (row.version !== expectedVersion) throw new ConflictException({ code: 'conflict', message: STALE });
  return row;
}

function toDto(row: WithholdingCodeRow, inUse: boolean): WithholdingCodeDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    appliesTo: row.appliesTo,
    rateBp: row.rateBp,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    isExample: row.isExample,
    signoffId: row.signoffId,
    inUse,
  };
}

/** The ids among `ids` that a bill, bill line or receipt of any entity and any status of the tenant names. */
async function inUseIds(tx: DbTransaction, tenantId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  // One transaction is one connection: the three reads run one after the other.
  const bills = await tx
    .select({ id: vendorBills.withholdingCodeId })
    .from(vendorBills)
    .where(and(eq(vendorBills.tenantId, tenantId), inArray(vendorBills.withholdingCodeId, ids)));
  const lines = await tx
    .select({ id: vendorBillLines.withholdingCodeId })
    .from(vendorBillLines)
    .where(
      and(eq(vendorBillLines.tenantId, tenantId), inArray(vendorBillLines.withholdingCodeId, ids)),
    );
  const receipts = await tx
    .select({ id: payments.withholdingCodeId })
    .from(payments)
    .where(and(eq(payments.tenantId, tenantId), inArray(payments.withholdingCodeId, ids)));
  const found = new Set<string>();
  for (const { id } of [...bills, ...lines, ...receipts]) if (id !== null) found.add(id);
  return found;
}

function nextDay(day: string): string {
  return new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
}

function overlapOf(error: unknown): boolean {
  const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
  return pg?.code === '23P01' && pg.constraint === 'withholding_codes_no_overlap';
}

function taken(code: string): WithholdingError {
  return new WithholdingError(
    'withholding_code_taken',
    `${code} already applies on some of these days. Pick a start date after its current period ends.`,
    { code },
  );
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
