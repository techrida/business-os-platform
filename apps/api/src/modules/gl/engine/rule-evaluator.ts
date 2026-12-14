// The pure steps of the posting engine (P7 unit F06): match rules to an event's components, balance the lines, and
// word the exceptions. No I/O; JournalBuilder does the reads.
import type {
  Condition,
  GlSide,
  PostingAccountSource,
  PostingComponent,
  PostingDimensionKey,
  PostingEventV2,
  PostingExceptionCode,
  PostingRuleFact,
} from '@bos/contracts';
import { moneyToString, parseMoney, roundMoney } from '@bos/money-rules';

import { ConditionError, evaluate } from '../../approvals/conditions';

export type PostingFacts = Record<PostingRuleFact, string | boolean>;

export interface RuleRow {
  eventType: string;
  componentKey: string;
  lineNo: number;
  side: GlSide;
  accountSource: PostingAccountSource;
  roleKey: string | null;
  linkPurpose: string | null;
  glAccountId: string | null;
  condition: Condition | null;
  carryDimensions: readonly PostingDimensionKey[];
  memoTemplate: string | null;
}

export type AccountRef =
  | { kind: 'role'; roleKey: string }
  | { kind: 'link'; ownerType: string; ownerId: string; purpose: string }
  | { kind: 'account'; glAccountId: string };

export interface DraftLine {
  componentKey: string;
  side: GlSide;
  account: AccountRef;
  amountNpr: string;
  amount: string;
  carry: readonly PostingDimensionKey[];
  component: PostingComponent;
  memo: string | null;
}

export type EngineFailure = {
  ok: false;
  code: PostingExceptionCode;
  detail: Record<string, string>;
};

export function ruleFacts(event: PostingEventV2, component: PostingComponent): PostingFacts {
  return {
    linkOwnerType: component.link?.ownerType ?? 'none',
    hasLink: component.link !== undefined,
    currency: event.currency,
    partyKind: event.party?.kind ?? 'none',
    sourceType: event.sourceType,
  };
}

function matches(rule: RuleRow, facts: PostingFacts): boolean {
  if (rule.condition === null) return true;
  try {
    return evaluate(rule.condition, facts);
  } catch (error) {
    if (error instanceof ConditionError) return false;
    throw error;
  }
}

/** One draft line per matching rule, components in event order and rules by line number. */
export function buildDraftLines(
  event: PostingEventV2,
  rules: readonly RuleRow[],
): { ok: true; lines: DraftLine[] } | EngineFailure {
  const lines: DraftLine[] = [];
  for (const component of event.components) {
    const facts = ruleFacts(event, component);
    const matched = rules
      .filter((r) => r.eventType === event.eventType && r.componentKey === component.key)
      .sort((a, b) => a.lineNo - b.lineNo)
      .filter((r) => matches(r, facts));
    if (matched.length === 0) {
      return {
        ok: false,
        code: 'NO_RULE',
        detail: { eventType: event.eventType, componentKey: component.key },
      };
    }
    for (const rule of matched) {
      let account: AccountRef;
      if (rule.accountSource === 'role') {
        account = { kind: 'role', roleKey: rule.roleKey ?? '' };
      } else if (rule.accountSource === 'fixed') {
        account = { kind: 'account', glAccountId: rule.glAccountId ?? '' };
      } else {
        const purpose = rule.linkPurpose ?? '';
        if (component.link === undefined) {
          return {
            ok: false,
            code: 'NO_ACCOUNT',
            detail: {
              eventType: event.eventType,
              componentKey: component.key,
              linkPurpose: purpose,
            },
          };
        }
        account =
          component.link.ownerType === 'gl_account' && purpose === 'self'
            ? { kind: 'account', glAccountId: component.link.ownerId }
            : {
                kind: 'link',
                ownerType: component.link.ownerType,
                ownerId: component.link.ownerId,
                purpose,
              };
      }
      lines.push({
        componentKey: component.key,
        side: rule.side,
        account,
        amountNpr: component.amountNpr,
        amount: component.amount,
        carry: rule.carryDimensions,
        component,
        memo: renderMemo(rule.memoTemplate, event, component) ?? component.memo ?? null,
      });
    }
  }
  return { ok: true, lines };
}

/**
 * Sums both sides. Equal: balanced. A difference within the tolerance: one rounding line on the short side. Beyond
 * it: the signed difference (debits minus credits). The only rounding in the engine (design U2-13).
 */
export function balanceLines(
  lines: readonly { side: GlSide; amountNpr: string }[],
  toleranceNpr: string,
):
  | { ok: true; totalNpr: string; rounding: { side: GlSide; amountNpr: string } | null }
  | { ok: false; differenceNpr: string } {
  let debit = parseMoney('0');
  let credit = parseMoney('0');
  for (const line of lines) {
    if (line.side === 'debit') debit = debit.plus(parseMoney(line.amountNpr));
    else credit = credit.plus(parseMoney(line.amountNpr));
  }
  const diff = debit.minus(credit);
  if (diff.isZero()) return { ok: true, totalNpr: moneyToString(debit), rounding: null };
  if (diff.abs().lte(parseMoney(toleranceNpr))) {
    return {
      ok: true,
      totalNpr: moneyToString(diff.gt(0) ? debit : credit),
      rounding: {
        side: diff.gt(0) ? 'credit' : 'debit',
        amountNpr: moneyToString(roundMoney(diff.abs())),
      },
    };
  }
  return { ok: false, differenceNpr: moneyToString(roundMoney(diff)) };
}

/** Fills {documentNumber}, {sourceType} and {componentKey}; an empty result is null. */
export function renderMemo(
  template: string | null,
  event: PostingEventV2,
  component: PostingComponent,
): string | null {
  if (template === null) return null;
  const values: Record<string, string> = {
    documentNumber: event.documentNumber ?? '',
    sourceType: event.sourceType,
    componentKey: component.key,
  };
  // One pass with a callback: a value is never read as a replacement pattern or filled in again.
  const text = template
    .replace(
      /\{(documentNumber|sourceType|componentKey)\}/g,
      (_match, key: string) => values[key] ?? '',
    )
    .trim();
  return text === '' ? null : text;
}

export interface FoldableLine {
  side: GlSide;
  glAccountId: string;
  amountNpr: string;
  amount: string;
  currency?: string;
  fxRate?: string;
  componentKey: string | null;
  sourceProvenance?: string;
  memo: string | null;
  dims: object;
}

function lineIdentity(line: FoldableLine): string {
  const dims = Object.entries(line.dims as Record<string, string | undefined>)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('|');
  return [
    line.side,
    line.glAccountId,
    line.currency ?? '',
    line.fxRate ?? '',
    line.componentKey ?? '',
    line.sourceProvenance ?? '',
    line.memo ?? '',
    dims,
  ].join('\u001f');
}

/**
 * Sum lines that are the same posting. A positive document amount whose NPR is still zero after that
 * sum cannot be stored, so the whole event is refused before any line is written.
 */
export function foldEquivalentLines<T extends FoldableLine>(
  lines: readonly T[],
  eventType: string,
): { ok: true; lines: T[] } | EngineFailure {
  const grouped: T[] = [];
  const index = new Map<string, number>();
  for (const line of lines) {
    const key = lineIdentity(line);
    const at = index.get(key);
    if (at === undefined) {
      index.set(key, grouped.length);
      grouped.push({ ...line });
      continue;
    }
    const prior = grouped[at]!;
    grouped[at] = {
      ...prior,
      amount: moneyToString(parseMoney(prior.amount).plus(parseMoney(line.amount))),
      amountNpr: moneyToString(parseMoney(prior.amountNpr).plus(parseMoney(line.amountNpr))),
    };
  }
  if (
    grouped.some((line) => parseMoney(line.amount).gt(0) && parseMoney(line.amountNpr).isZero())
  ) {
    return {
      ok: false,
      code: 'POSTING_REFUSED_BY_DATABASE',
      detail: {
        eventType,
        cause: 'ZERO_NPR',
        phase: 'preflight',
        constraint: 'journal_lines_amounts_check',
      },
    };
  }
  return { ok: true, lines: grouped.filter((line) => !parseMoney(line.amountNpr).isZero()) };
}

/** A loader attaches this when consumption cannot be proved. It is not part of the public event schema. */
export function sourceFailureOf(event: object): EngineFailure | undefined {
  const failure = (event as { sourceFailure?: EngineFailure }).sourceFailure;
  if (failure === undefined || failure.ok !== false || typeof failure.code !== 'string')
    return undefined;
  return failure;
}

/** The plain words of an exception: the bell notice body and the preview's reason. */
export function exceptionReason(
  code: PostingExceptionCode,
  detail: Record<string, string>,
): string {
  switch (code) {
    case 'NO_RULE':
      return detail.nothingToPost === 'true'
        ? 'Nothing to post'
        : `No posting rule covers ${detail.componentKey ?? ''} on ${detail.eventType ?? ''}`;
    case 'NO_ACCOUNT':
      if (detail.roleKey !== undefined) {
        return `The account role ${detail.roleKey} has no account on that date`;
      }
      if (detail.linkPurpose !== undefined) {
        return `No ${detail.linkPurpose} account is linked for ${detail.ownerType ?? 'this line'}`;
      }
      return 'The account on the rule is missing or retired';
    case 'UNBALANCED':
      return `Debits and credits differ by NPR ${detail.differenceNpr ?? ''}`;
    case 'PERIOD_CLOSED':
      return `${detail.periodName ?? ''} is hard closed`;
    case 'PERIOD_NOT_SET_UP':
      return `No accounting period covers ${detail.accountingDate ?? ''}`;
    case 'SOURCE_MISSING':
      if (detail.cause !== undefined) {
        return `NPR consumption cannot be proved (${detail.cause})`;
      }
      return detail.originalEventId !== undefined
        ? 'The document it reverses has no journal yet'
        : 'The source document could not be read';
    case 'EXAMPLE_CONFIG':
      return 'Example rules or accounts cannot post to live books';
    case 'POSTING_REFUSED_BY_DATABASE':
      if (detail.cause === 'ZERO_NPR') {
        return 'A positive source amount has no NPR value; this event needs a lossless line match before it can post';
      }
      return `The database refused the journal (${detail.constraint ?? detail.sqlState ?? ''})`;
  }
}
