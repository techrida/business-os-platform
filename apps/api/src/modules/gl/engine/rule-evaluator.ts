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

export function ruleFacts(_event: PostingEventV2, _component: PostingComponent): PostingFacts {
  throw new Error('not implemented');
}

export function buildDraftLines(
  _event: PostingEventV2,
  _rules: readonly RuleRow[],
): { ok: true; lines: DraftLine[] } | EngineFailure {
  throw new Error('not implemented');
}

export function balanceLines(
  _lines: readonly { side: GlSide; amountNpr: string }[],
  _toleranceNpr: string,
):
  | { ok: true; totalNpr: string; rounding: { side: GlSide; amountNpr: string } | null }
  | { ok: false; differenceNpr: string } {
  throw new Error('not implemented');
}

export function renderMemo(
  _template: string | null,
  _event: PostingEventV2,
  _component: PostingComponent,
): string | null {
  throw new Error('not implemented');
}

export function exceptionReason(
  _code: PostingExceptionCode,
  _detail: Record<string, string>,
): string {
  throw new Error('not implemented');
}
