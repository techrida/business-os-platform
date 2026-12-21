// Builds the journal of one posting event from the rule set in force, without writing (P7 unit F06). Shared by the
// poster (GlPosterService) and the preview (PostingPreviewService); F08's rebuild uses it too.
import {
  ConditionSchema,
  type GlSide,
  type PostingDimensionKey,
  type PostingEventV2,
} from '@bos/contracts';
import {
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  glBooks,
  journalLines,
  journals,
  postingEvents,
  postingRuleSets,
  postingRules,
} from '@bos/db';
import { parseMoney } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import {
  type AccountRef,
  balanceLines,
  buildDraftLines,
  type DraftLine,
  type EngineFailure,
  foldEquivalentLines,
  type RuleRow,
  sourceFailureOf,
} from './rule-evaluator';

export interface BooksView {
  state: 'setup' | 'trial' | 'live';
  generation: number;
  booksStartDate: string | null;
  toleranceNpr: string;
}

export interface BuiltLine {
  glAccountId: string;
  accountCode: string;
  accountName: string;
  isControl: boolean;
  isExample: boolean;
  side: GlSide;
  amountNpr: string;
  amount: string;
  /** A reversal line's own currency and rate (the original line's); otherwise the event's. */
  currency?: string;
  fxRate?: string;
  componentKey: string | null;
  /** Internal source facts for as-built lines; never part of the public posting-event schema. */
  sourceProvenance?: string;
  memo: string | null;
  dims: {
    customerPartyId?: string;
    vendorPartyId?: string;
    employeeId?: string;
    projectId?: string;
    costCenterId?: string;
    departmentId?: string;
    taxCodeId?: string;
    withholdingCodeId?: string;
    bankAccountId?: string;
    cashAccountId?: string;
    assetId?: string;
    openItemId?: string;
  };
}

export type BuiltJournal =
  | {
      ok: true;
      journalType: 'system' | 'reversal';
      reversesJournalId: string | null;
      ruleSetId: string | null;
      ruleSetIsExample: boolean;
      lines: BuiltLine[];
      totalNpr: string;
    }
  | { ok: true; nothingToPost: true }
  | EngineFailure;

/** The entity's books; no row reads as setup, generation 0, tolerance 0.05. */
export async function readBooks(tx: DbTransaction, scope: TxScope): Promise<BooksView> {
  const [row] = await tx
    .select({
      state: glBooks.state,
      generation: glBooks.currentGeneration,
      booksStartDate: glBooks.booksStartDate,
      toleranceNpr: glBooks.roundingToleranceNpr,
    })
    .from(glBooks)
    .where(
      and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
    );
  return row ?? { state: 'setup', generation: 0, booksStartDate: null, toleranceNpr: '0.05' };
}

type AccountRow = typeof glAccounts.$inferSelect;
type Dims = BuiltLine['dims'];

const flip = (side: GlSide): GlSide => (side === 'debit' ? 'credit' : 'debit');

@Injectable()
export class JournalBuilder {
  /**
   * The journal `event` would get on `accountingDate`. `row` is the stored event (null for a preview). A reversal
   * copies the original's journal with the sides swapped; otherwise the rule set in force on the date (or
   * `options.ruleSetId`) picks the lines. Reads only; the caller decides the period, the number and the insert.
   */
  async build(
    tx: DbTransaction,
    scope: TxScope,
    books: BooksView,
    row: PostingEventRow | null,
    event: PostingEventV2,
    accountingDate: string,
    options?: { ruleSetId?: string },
  ): Promise<BuiltJournal> {
    const blocked = sourceFailureOf(event);
    if (blocked !== undefined) return blocked;

    const inScope = <T extends { tenantId: AnyPgColumn; organizationId: AnyPgColumn }>(t: T) => [
      eq(t.tenantId, scope.tenantId),
      eq(t.organizationId, scope.organizationId),
    ];

    let originalId = row?.reversesEventId ?? null;
    if (originalId === null && event.reverses !== undefined) {
      const [original] = await tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          and(
            ...inScope(postingEvents),
            eq(postingEvents.sourceType, event.reverses.sourceType),
            eq(postingEvents.sourceId, event.reverses.sourceId),
            eq(postingEvents.event, event.reverses.eventType),
          ),
        );
      originalId = original?.id ?? null;
    }
    if (event.reverses !== undefined || originalId !== null) {
      return this.reversal(tx, scope, books, event, originalId, accountingDate);
    }

    if (event.components.length === 0) return { ok: true, nothingToPost: true };

    const [set] = options?.ruleSetId
      ? await tx
          .select()
          .from(postingRuleSets)
          .where(and(...inScope(postingRuleSets), eq(postingRuleSets.id, options.ruleSetId)))
      : await tx
          .select()
          .from(postingRuleSets)
          .where(
            and(
              ...inScope(postingRuleSets),
              inArray(postingRuleSets.status, ['active', 'retired']),
              lte(postingRuleSets.effectiveFrom, accountingDate),
            ),
          )
          .orderBy(desc(postingRuleSets.effectiveFrom), desc(postingRuleSets.version))
          .limit(1);
    if (set === undefined) {
      return {
        ok: false,
        code: 'NO_RULE',
        detail: options?.ruleSetId
          ? { eventType: event.eventType, ruleSetId: options.ruleSetId }
          : { eventType: event.eventType },
      };
    }

    const ruleRows = await tx
      .select()
      .from(postingRules)
      .where(
        and(
          ...inScope(postingRules),
          eq(postingRules.ruleSetId, set.id),
          eq(postingRules.eventType, event.eventType),
        ),
      );
    const rules: RuleRow[] = ruleRows.map((r) => ({
      eventType: r.eventType,
      componentKey: r.componentKey,
      lineNo: r.lineNo,
      side: r.side,
      accountSource: r.accountSource,
      roleKey: r.roleKey,
      linkPurpose: r.linkPurpose,
      glAccountId: r.glAccountId,
      condition: r.condition === null ? null : ConditionSchema.parse(r.condition),
      carryDimensions: r.carryDimensions as PostingDimensionKey[],
      memoTemplate: r.memoTemplate,
    }));

    const draft = buildDraftLines(event, rules);
    if (!draft.ok) return draft;

    const resolved = new Map<string, AccountRow | EngineFailure>();
    const resolve = async (
      ref: AccountRef,
      componentKey: string,
    ): Promise<AccountRow | EngineFailure> => {
      const key = JSON.stringify(ref);
      const cached = resolved.get(key);
      if (cached !== undefined) return cached;
      const result = await this.resolveAccount(
        tx,
        scope,
        ref,
        event.eventType,
        componentKey,
        accountingDate,
      );
      resolved.set(key, result);
      return result;
    };

    const lines: BuiltLine[] = [];
    for (const line of draft.lines) {
      const account = await resolve(line.account, line.componentKey);
      if ('ok' in account) return account;
      lines.push({
        glAccountId: account.id,
        accountCode: account.code,
        accountName: account.name,
        isControl: account.isControl,
        isExample: account.isExample,
        side: line.side,
        amountNpr: line.amountNpr,
        amount: line.amount,
        ...(internalMoney(line.component) === undefined
          ? {}
          : {
              currency: internalMoney(line.component)!.currency,
              fxRate: internalMoney(line.component)!.fxRate,
              sourceProvenance: internalMoney(line.component)!.provenance,
            }),
        componentKey: line.componentKey,
        memo: line.memo,
        dims: dimsOf(event, line, account.isControl),
      });
    }

    const folded = foldEquivalentLines(lines, event.eventType);
    if (!folded.ok) return folded;
    if (folded.lines.length === 0) return { ok: true, nothingToPost: true };

    const bal = balanceLines(folded.lines, books.toleranceNpr);
    if (!bal.ok) {
      return {
        ok: false,
        code: 'UNBALANCED',
        detail: { eventType: event.eventType, differenceNpr: bal.differenceNpr },
      };
    }
    const postedLines = folded.lines;
    if (bal.rounding !== null) {
      const account = await resolve({ kind: 'role', roleKey: 'rounding' }, 'rounding');
      if ('ok' in account) return account;
      postedLines.push({
        glAccountId: account.id,
        accountCode: account.code,
        accountName: account.name,
        isControl: account.isControl,
        isExample: account.isExample,
        side: bal.rounding.side,
        amountNpr: bal.rounding.amountNpr,
        amount: '0',
        currency: 'NPR',
        fxRate: '1',
        componentKey: 'rounding',
        memo: null,
        dims: {},
      });
    }

    if (books.state === 'live' && (set.isExample || postedLines.some((l) => l.isExample))) {
      return {
        ok: false,
        code: 'EXAMPLE_CONFIG',
        detail: { eventType: event.eventType, ruleSetId: set.id },
      };
    }

    return {
      ok: true,
      journalType: 'system',
      reversesJournalId: null,
      ruleSetId: set.id,
      ruleSetIsExample: set.isExample,
      lines: postedLines,
      totalNpr: bal.totalNpr,
    };
  }

  /** The original's journal in this generation, sides swapped. */
  private async reversal(
    tx: DbTransaction,
    scope: TxScope,
    books: BooksView,
    event: PostingEventV2,
    originalId: string | null,
    accountingDate: string,
  ): Promise<BuiltJournal> {
    if (originalId === null) {
      return {
        ok: false,
        code: 'SOURCE_MISSING',
        detail: { eventType: event.eventType, originalEventId: 'missing' },
      };
    }
    const [original] = await tx
      .select()
      .from(journals)
      .where(
        and(
          eq(journals.tenantId, scope.tenantId),
          eq(journals.organizationId, scope.organizationId),
          eq(journals.postingEventId, originalId),
          eq(journals.generation, books.generation),
          isNull(journals.reversesJournalId),
        ),
      )
      .orderBy(desc(journals.revision))
      .limit(1);
    if (original === undefined) {
      return {
        ok: false,
        code: 'SOURCE_MISSING',
        detail: { eventType: event.eventType, originalEventId: originalId },
      };
    }
    const rows = await tx
      .select({ line: journalLines, account: glAccounts })
      .from(journalLines)
      .innerJoin(
        glAccounts,
        and(
          eq(glAccounts.tenantId, journalLines.tenantId),
          eq(glAccounts.organizationId, journalLines.organizationId),
          eq(glAccounts.id, journalLines.glAccountId),
        ),
      )
      .where(
        and(
          eq(journalLines.tenantId, scope.tenantId),
          eq(journalLines.organizationId, scope.organizationId),
          eq(journalLines.journalId, original.id),
        ),
      )
      .orderBy(asc(journalLines.lineNo));
    // J5 refuses a line on an account that is retired, not postable or not in force on the reversal's date; say so as
    // an exception instead of letting the insert fail and the event come back every sweep.
    const unusable = rows.find(
      ({ account }) =>
        account.status !== 'active' ||
        !account.isPostable ||
        account.effectiveFrom > accountingDate ||
        (account.effectiveTo !== null && account.effectiveTo <= accountingDate),
    );
    if (unusable !== undefined) {
      return {
        ok: false,
        code: 'NO_ACCOUNT',
        detail: {
          eventType: event.eventType,
          originalEventId: originalId,
          glAccountId: unusable.account.id,
        },
      };
    }
    const lines: BuiltLine[] = rows.map(({ line, account }) => {
      const wasDebit = parseMoney(line.debitNpr).gt(0);
      const dims: Dims = {};
      for (const key of DIM_KEYS) {
        const value = line[key];
        if (value !== null) dims[key] = value;
      }
      return {
        glAccountId: account.id,
        accountCode: account.code,
        accountName: account.name,
        isControl: account.isControl,
        isExample: account.isExample,
        side: flip(wasDebit ? 'debit' : 'credit'),
        amountNpr: wasDebit ? line.debitNpr : line.creditNpr,
        amount: line.amount,
        currency: line.currency,
        fxRate: line.fxRate,
        componentKey: line.componentKey,
        memo: line.memo,
        dims,
      };
    });
    return {
      ok: true,
      journalType: 'reversal',
      reversesJournalId: original.id,
      ruleSetId: original.ruleSetId,
      ruleSetIsExample: false,
      lines,
      totalNpr: original.totalNpr,
    };
  }

  /** The postable account a rule's reference names on the date; the same tests as trigger J5. */
  private async resolveAccount(
    tx: DbTransaction,
    scope: TxScope,
    ref: AccountRef,
    eventType: string,
    componentKey: string,
    accountingDate: string,
  ): Promise<AccountRow | EngineFailure> {
    let accountId: string;
    if (ref.kind === 'role') {
      const [role] = await tx
        .select({ glAccountId: glAccountRoles.glAccountId })
        .from(glAccountRoles)
        .where(
          and(
            eq(glAccountRoles.tenantId, scope.tenantId),
            eq(glAccountRoles.organizationId, scope.organizationId),
            eq(glAccountRoles.roleKey, ref.roleKey),
            lte(glAccountRoles.effectiveFrom, accountingDate),
          ),
        )
        .orderBy(desc(glAccountRoles.effectiveFrom))
        .limit(1);
      if (role === undefined) {
        return {
          ok: false,
          code: 'NO_ACCOUNT',
          detail: { eventType, componentKey, roleKey: ref.roleKey },
        };
      }
      accountId = role.glAccountId;
    } else if (ref.kind === 'link') {
      const [link] = await tx
        .select({ glAccountId: glAccountLinks.glAccountId })
        .from(glAccountLinks)
        .where(
          and(
            eq(glAccountLinks.tenantId, scope.tenantId),
            eq(glAccountLinks.organizationId, scope.organizationId),
            eq(glAccountLinks.ownerType, ref.ownerType),
            eq(glAccountLinks.ownerId, ref.ownerId),
            eq(glAccountLinks.purpose, ref.purpose),
          ),
        );
      if (link === undefined) {
        return {
          ok: false,
          code: 'NO_ACCOUNT',
          detail: {
            eventType,
            componentKey,
            ownerType: ref.ownerType,
            ownerId: ref.ownerId,
            linkPurpose: ref.purpose,
          },
        };
      }
      accountId = link.glAccountId;
    } else {
      accountId = ref.glAccountId;
    }
    const [account] = await tx
      .select()
      .from(glAccounts)
      .where(
        and(
          eq(glAccounts.tenantId, scope.tenantId),
          eq(glAccounts.organizationId, scope.organizationId),
          eq(glAccounts.id, accountId),
        ),
      );
    if (
      account === undefined ||
      account.status !== 'active' ||
      !account.isPostable ||
      account.effectiveFrom > accountingDate ||
      (account.effectiveTo !== null && account.effectiveTo <= accountingDate)
    ) {
      return {
        ok: false,
        code: 'NO_ACCOUNT',
        detail: {
          eventType,
          componentKey,
          glAccountId: accountId,
          ...(ref.kind === 'role' ? { roleKey: ref.roleKey } : {}),
        },
      };
    }
    return account;
  }
}

function internalMoney(
  component: unknown,
): { currency: string; fxRate: string; provenance: string } | undefined {
  if (component === null || typeof component !== 'object') return undefined;
  const money = (component as { sourceMoney?: unknown }).sourceMoney;
  if (money === null || typeof money !== 'object') return undefined;
  const row = money as Record<string, unknown>;
  if (
    typeof row.currency !== 'string' ||
    typeof row.fxRate !== 'string' ||
    typeof row.provenance !== 'string'
  )
    return undefined;
  return { currency: row.currency, fxRate: row.fxRate, provenance: row.provenance };
}

const DIM_KEYS = [
  'customerPartyId',
  'vendorPartyId',
  'employeeId',
  'projectId',
  'costCenterId',
  'departmentId',
  'taxCodeId',
  'withholdingCodeId',
  'bankAccountId',
  'cashAccountId',
  'assetId',
  'openItemId',
] as const satisfies readonly (keyof Dims)[];

const PARTY_COLUMN = {
  customer: 'customerPartyId',
  vendor: 'vendorPartyId',
  employee: 'employeeId',
} as const;

/** The dimension columns of one line: the carried keys, plus the party and open item on a control account. */
function dimsOf(event: PostingEventV2, line: DraftLine, isControl: boolean): Dims {
  const dims: Dims = {};
  const party = (): void => {
    if (event.party !== undefined) dims[PARTY_COLUMN[event.party.kind]] = event.party.id;
  };
  for (const key of line.carry) {
    if (key === 'party') party();
    else if (key === 'bankAccountId' || key === 'cashAccountId') {
      const ownerType = key === 'bankAccountId' ? 'company_bank_account' : 'cash_account';
      if (line.component.link?.ownerType === ownerType) dims[key] = line.component.link.ownerId;
    } else {
      const value = line.component.dims?.[key];
      if (value !== undefined) dims[key] = value;
    }
  }
  if (isControl) {
    party();
    const openItemId = line.component.dims?.openItemId;
    if (openItemId !== undefined) dims.openItemId = openItemId;
  }
  return dims;
}
