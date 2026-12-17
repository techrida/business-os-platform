import { cashAccounts, companyBankAccounts, scoped } from '@bos/db';
import { ConflictException, HttpException, HttpStatus } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { withTx, type Actor, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { hiddenBankAccountIds } from './bank-access';
import type { AccountRef } from './bank.rules';

export const BANK_ERROR_CODES = {
  cash_account_name_taken: 409,
  cash_account_has_balance: 409,
  BANK_ENTRY_ACCOUNTS_INVALID: 422,
  FX_RATE_REQUIRED: 422,
  sole_eligible_reason_required: 422,
  CHEQUE_NUMBER_TAKEN: 409,
  CHEQUE_SOURCE_NOT_REVERSIBLE: 409,
  DEPOSIT_ALREADY_ASSIGNED: 409,
  DEPOSIT_ACCOUNT_CURRENCY: 409,
  BANK_ACCOUNT_INVALID: 422,
  BANK_ENTRY_IN_RECONCILIATION: HttpStatus.CONFLICT,
} as const;
export type BankErrorCode = keyof typeof BANK_ERROR_CODES;

export class BankError extends HttpException {
  constructor(code: BankErrorCode, message: string, details?: Record<string, unknown>) {
    super({ code, message, ...details }, BANK_ERROR_CODES[code]);
  }
}

export function staleVersion(): ConflictException {
  return new ConflictException({
    code: 'conflict',
    message: 'This record was changed by someone else; reload it and try again',
  });
}

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function runBankCommand<T>(
  db: Db,
  ctx: { scope: TxScope; actor: Actor },
  spec: {
    command: string;
    key: string;
    id: string | null;
    body: unknown;
    status: number;
  },
  work: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  return withTx(db, ctx.scope, ctx.actor, async (tx) => {
    const done = await withIdempotency(
      tx,
      {
        command: spec.command,
        key: spec.key,
        body: { id: spec.id, body: spec.body, organizationId: ctx.scope.organizationId },
      },
      async () => ({ status: spec.status, response: await work(tx) }),
    );
    return done.response;
  });
}

export async function loadActiveAccount(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
  account: AccountRef,
  opts?: {
    currency?: string;
    errorCode?: BankErrorCode;
    errorMessage?: string;
  },
): Promise<{ name: string; currency: string }> {
  const code = opts?.errorCode ?? 'BANK_ACCOUNT_INVALID';
  const message = opts?.errorMessage ?? 'Choose an active bank account of this company';
  if (account.kind === 'bank') {
    const [row] = await tx
      .select({
        name: companyBankAccounts.name,
        currency: companyBankAccounts.currency,
        status: companyBankAccounts.status,
      })
      .from(companyBankAccounts)
      .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, account.id)))
      .for('share');
    const hidden = new Set(await hiddenBankAccountIds(tx, scope, principal));
    if (
      !row ||
      row.status !== 'active' ||
      (opts?.currency !== undefined && row.currency !== opts.currency) ||
      hidden.has(account.id)
    ) {
      throw new BankError(code, message);
    }
    return { name: row.name, currency: row.currency };
  }
  const [row] = await tx
    .select({
      name: cashAccounts.name,
      currency: cashAccounts.currency,
      status: cashAccounts.status,
    })
    .from(cashAccounts)
    .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, account.id)))
    .for('share');
  if (
    !row ||
    row.status !== 'active' ||
    (opts?.currency !== undefined && row.currency !== opts.currency)
  ) {
    throw new BankError(code, message);
  }
  return { name: row.name, currency: row.currency };
}
