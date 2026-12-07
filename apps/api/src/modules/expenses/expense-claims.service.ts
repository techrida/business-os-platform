// Expense claims (P7 unit H14): the header, the lines with their dated FX conversion, the receipts, the policy flags,
// submit and cancel. H15 adds the approval route; H16 the advance. Every read of the five tables runs in withTx.
import {
  type CreateExpenseClaimBody,
  type ExpenseClaimDto,
  type ExpenseClaimListItemDto,
  type ExpenseClaimPreviewDto,
  type ListExpenseClaimsQuery,
  type PeopleVersionBodySchema,
  type PutExpenseClaimLinesBody,
  type UpdateExpenseClaimBody,
} from '@bos/contracts';
import { expenseClaims } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { z } from 'zod';

import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { EmployeesService } from '../employees/employees.service';
import { ExpensePolicyService } from './expense-policy';
import { ExpensesCaller } from './expenses.caller';

/** Injection token for a test clock (pattern cost-rates.service.ts:56-57). */
export const EXPENSES_CLOCK = Symbol('EXPENSES_CLOCK');

/** `{ expectedVersion }` (contracts export the schema only). */
export type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export type ClaimRow = typeof expenseClaims.$inferSelect;
export interface ClaimHead {
  row: ClaimRow;
  employeeUserId: string | null;
}

@Injectable()
export class ExpenseClaimsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ExpensesCaller,
    private readonly employees: EmployeesService,
    private readonly money: MoneyService,
    private readonly numbering: NumberingService,
    private readonly documents: DocumentsService,
    private readonly policy: ExpensePolicyService,
    @Optional() @Inject(EXPENSES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  create(_body: CreateExpenseClaimBody): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  update(_id: string, _body: UpdateExpenseClaimBody): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  putLines(_id: string, _body: PutExpenseClaimLinesBody): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  preview(_id: string): Promise<ExpenseClaimPreviewDto> {
    throw new Error('not implemented');
  }

  /**
   * Finds the claim first (404 for one the caller cannot write, D10), then checks the key and parses the body, so a
   * caller of another tenant learns nothing from a 400.
   */
  submit(
    _id: string,
    _rawBody: unknown,
    _idempotencyKey: string | undefined,
  ): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  cancel(_id: string, _body: PeopleVersionBody): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  list(
    _query: ListExpenseClaimsQuery,
  ): Promise<{ items: ExpenseClaimListItemDto[]; total: number }> {
    throw new Error('not implemented');
  }

  get(_id: string): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }

  /** For the document policy and for H15. Locks the claim row alone, then reads it with its employee's login. */
  loadHead(
    _tx: DbTransaction,
    _scope: TxScope,
    _id: string,
    _lock: 'update' | 'share' | null,
  ): Promise<ClaimHead | null> {
    throw new Error('not implemented');
  }

  /** For H15. */
  toDto(_tx: DbTransaction, _scope: TxScope, _row: ClaimRow): Promise<ExpenseClaimDto> {
    throw new Error('not implemented');
  }
}
