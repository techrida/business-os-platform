import { allocationFx, Dec } from '@bos/money-rules';

/** The immutable, per-side NPR consumption frozen with an allocation event. */
export interface AllocationConsumption {
  v: 1;
  debitNpr: string;
  creditNpr: string;
}

export type UnresolvedReason =
  'legacy_order_unproven' | 'conflicting_postings' | 'mixed_version_history' | 'malformed_history';

/** A bounded marker preserves a valid settlement when its historic NPR take cannot be proved. */
export type UnresolvedAllocationConsumption = {
  v: 1;
  unresolved: UnresolvedReason;
};

const FIXED_NPR = /^-?(?:0|[1-9]\d{0,11})\.\d{2}$/;
const DECIMAL_MONEY = /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

function checkedNpr(value: unknown): Dec {
  if (typeof value !== 'string' || !FIXED_NPR.test(value)) {
    throw new Error('allocation consumption must use fixed two-decimal NPR strings');
  }
  return new Dec(value);
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseMoneyString(value: unknown): Dec | null {
  if (typeof value !== 'string' || !DECIMAL_MONEY.test(value)) return null;
  return new Dec(value);
}

/** Validate the stored representation without rounding or coercing malformed values. */
export function parseAllocationConsumption(
  value: unknown,
): AllocationConsumption | UnresolvedAllocationConsumption {
  const row = asPlainObject(value);
  if (row === null) {
    throw new Error('allocation consumption is malformed');
  }
  if (row.v !== 1) throw new Error('allocation consumption version is unsupported');
  if (typeof row.unresolved === 'string') {
    if (
      row.unresolved === 'legacy_order_unproven' ||
      row.unresolved === 'conflicting_postings' ||
      row.unresolved === 'mixed_version_history' ||
      row.unresolved === 'malformed_history'
    ) {
      if (Object.keys(row).some((key) => !['v', 'unresolved'].includes(key))) {
        throw new Error('unresolved allocation consumption has unexpected fields');
      }
      return { v: 1, unresolved: row.unresolved };
    }
    throw new Error('allocation consumption reason is unsupported');
  }
  if (Object.keys(row).some((key) => !['v', 'debitNpr', 'creditNpr'].includes(key))) {
    throw new Error('allocation consumption has unexpected fields');
  }
  const debitNpr = checkedNpr(row.debitNpr);
  const creditNpr = checkedNpr(row.creditNpr);
  if (
    !debitNpr.isZero() &&
    !creditNpr.isZero() &&
    debitNpr.isNegative() !== creditNpr.isNegative()
  ) {
    throw new Error('allocation consumption sides must have the same sign');
  }
  return { v: 1, debitNpr: debitNpr.toFixed(2), creditNpr: creditNpr.toFixed(2) };
}

/**
 * Read the frozen pair. A missing `consumption` key is unproven legacy history, not a take of zero.
 * Malformed or unresolved evidence stays a posting blocker.
 */
export function consumptionForPosting(
  payload: unknown,
): { ok: true; consumption: AllocationConsumption } | { ok: false; cause: UnresolvedReason } {
  const body = asPlainObject(payload);
  if (body === null || !Object.prototype.hasOwnProperty.call(body, 'consumption')) {
    return { ok: false, cause: 'legacy_order_unproven' };
  }
  try {
    const parsed = parseAllocationConsumption(body.consumption);
    if ('unresolved' in parsed) return { ok: false, cause: parsed.unresolved };
    return { ok: true, consumption: parsed };
  } catch {
    return { ok: false, cause: 'malformed_history' };
  }
}

/** Bind a forward allocation posting event payload to its allocation row and frozen item currency. */
export function validateAllocationEventPayload(
  payload: unknown,
  alloc: { debitItemId: string; creditItemId: string; amount: string },
  itemCurrency: string,
): { ok: true; hasConsumption: boolean } | { ok: false; cause: UnresolvedReason } {
  const body = asPlainObject(payload);
  if (body === null) return { ok: false, cause: 'malformed_history' };
  const amount = parseMoneyString(body.amount);
  const expectedAmount = parseMoneyString(alloc.amount);
  if (
    body.debitItemId !== alloc.debitItemId ||
    body.creditItemId !== alloc.creditItemId ||
    body.currency !== itemCurrency ||
    amount === null ||
    expectedAmount === null ||
    !expectedAmount.gt(0) ||
    !amount.eq(expectedAmount)
  ) {
    return { ok: false, cause: 'malformed_history' };
  }
  return { ok: true, hasConsumption: Object.prototype.hasOwnProperty.call(body, 'consumption') };
}

/** Bind a reversal allocation posting event payload to its reversal row and parent. */
export function validateReversalEventPayload(
  payload: unknown,
  reversal: {
    reversesAllocationId: string;
    debitItemId: string;
    creditItemId: string;
    amount: string;
  },
  itemCurrency: string,
): { ok: true; hasConsumption: boolean } | { ok: false; cause: UnresolvedReason } {
  const body = asPlainObject(payload);
  if (body === null) return { ok: false, cause: 'malformed_history' };
  const amount = parseMoneyString(body.amount);
  const expectedAmount = parseMoneyString(reversal.amount);
  if (
    body.reversesAllocationId !== reversal.reversesAllocationId ||
    body.debitItemId !== reversal.debitItemId ||
    body.creditItemId !== reversal.creditItemId ||
    amount === null ||
    expectedAmount === null ||
    !expectedAmount.lt(0) ||
    !amount.eq(expectedAmount)
  ) {
    return { ok: false, cause: 'malformed_history' };
  }
  if (
    Object.prototype.hasOwnProperty.call(body, 'currency') &&
    body.currency !== undefined &&
    body.currency !== itemCurrency
  ) {
    return { ok: false, cause: 'malformed_history' };
  }
  return { ok: true, hasConsumption: Object.prototype.hasOwnProperty.call(body, 'consumption') };
}

/**
 * A reversal payload with no consumption key may still copy the parent journal.
 * A present pair must be the exact sign inverse; anything else conflicts.
 */
export function reversalIdentity(
  parent: AllocationConsumption,
  reversalPayload: unknown,
): 'exact' | 'absent' | 'conflict' {
  const body = asPlainObject(reversalPayload);
  if (body === null || !Object.prototype.hasOwnProperty.call(body, 'consumption')) return 'absent';
  try {
    const expected = reverseAllocationNpr(parent);
    const parsed = parseAllocationConsumption(body.consumption);
    if ('unresolved' in parsed) return 'conflict';
    return parsed.debitNpr === expected.debitNpr && parsed.creditNpr === expected.creditNpr
      ? 'exact'
      : 'conflict';
  } catch {
    return 'conflict';
  }
}

/** Equal source rates leave an NPR difference to rounding. Unequal rates are realized FX. */
export function fxPostingKind(
  debitRate: string,
  creditRate: string,
  debitNpr: Dec,
  creditNpr: Dec,
): 'gain' | 'loss' | 'residual' | 'none' {
  const diff = creditNpr.minus(debitNpr);
  if (diff.isZero()) return 'none';
  if (new Dec(debitRate).eq(new Dec(creditRate))) return 'residual';
  return diff.gt(0) ? 'gain' : 'loss';
}

/** Return the exact signed per-side takes; unresolved or absent evidence is a posting blocker. */
export function allocationNpr(consumption: unknown): { debitSideNpr: Dec; creditSideNpr: Dec } {
  const parsed = parseAllocationConsumption(consumption);
  if ('unresolved' in parsed) {
    throw new Error(`allocation consumption is unresolved: ${parsed.unresolved}`);
  }
  return { debitSideNpr: new Dec(parsed.debitNpr), creditSideNpr: new Dec(parsed.creditNpr) };
}

/** A reversal must be the exact sign inverse of its original frozen pair. */
export function reverseAllocationNpr(original: unknown): AllocationConsumption {
  const pair = allocationNpr(original);
  return {
    v: 1,
    debitNpr: pair.debitSideNpr.negated().toFixed(2),
    creditNpr: pair.creditSideNpr.negated().toFixed(2),
  };
}

export interface AllocationItemSource {
  sourceType: string;
}

/** Reversal offsets are only the same-source item pairs the payment writers create. */
export function isOffsetAllocation(
  debit: AllocationItemSource,
  credit: AllocationItemSource,
): boolean {
  return (
    debit.sourceType === credit.sourceType &&
    (debit.sourceType === 'payment' || debit.sourceType === 'vendor_payment')
  );
}

export interface LegacyOpenItem {
  id: string;
  side: 'receivable' | 'payable';
  currency: string;
  amount: string;
  amountNpr: string;
  fxRate: string;
  customerPartyId: string | null;
  vendorPartyId: string | null;
}

export interface PostedJournalLineFact {
  glAccountId: string;
  debitNpr: string;
  creditNpr: string;
  currency: string;
  amount: string;
  fxRate: string;
  componentKey: string | null;
  customerPartyId: string | null;
  vendorPartyId: string | null;
  openItemId: string | null;
}

export interface PostedJournalFact {
  id: string;
  generation: number;
  revision: number;
  postingEventId: string;
  journalType: string;
  reversesJournalId: string | null;
  sourceType: string;
  sourceId: string;
  totalNpr: string;
  lines: readonly PostedJournalLineFact[];
}

export type AuthoritativeJournalResult =
  | { status: 'none' }
  | { status: 'ok'; consumption: AllocationConsumption }
  | { status: 'error'; cause: UnresolvedReason };

function partyMatchesItem(
  line: PostedJournalLineFact,
  side: 'receivable' | 'payable',
  partyId: string,
): boolean {
  if (side === 'receivable') {
    return line.customerPartyId === partyId && line.vendorPartyId === null;
  }
  return line.vendorPartyId === partyId && line.customerPartyId === null;
}

function extractPairFromJournal(
  journal: PostedJournalFact,
  allocAmount: Dec,
  debitItem: LegacyOpenItem,
  creditItem: LegacyOpenItem,
  partyId: string,
): { ok: true; consumption: AllocationConsumption } | { ok: false; cause: UnresolvedReason } {
  const isReceivable = debitItem.side === 'receivable';
  const creditKey = isReceivable ? 'ar_advance_applied' : 'ap_settled';
  const debitKey = isReceivable ? 'ar_settled' : 'ap_advance_applied';

  const creditLines = journal.lines.filter((line) => line.componentKey === creditKey);
  const debitLines = journal.lines.filter((line) => line.componentKey === debitKey);
  if (creditLines.length !== 1 || debitLines.length !== 1) {
    return { ok: false, cause: 'malformed_history' };
  }
  const creditLine = creditLines[0]!;
  const debitLine = debitLines[0]!;

  const creditTake = new Dec(creditLine.debitNpr);
  const debitTake = new Dec(debitLine.creditNpr);
  if (
    !creditTake.gt(0) ||
    !new Dec(creditLine.creditNpr).isZero() ||
    creditLine.openItemId !== creditItem.id ||
    !partyMatchesItem(creditLine, debitItem.side, partyId) ||
    creditLine.currency !== creditItem.currency ||
    !new Dec(creditLine.fxRate).eq(creditItem.fxRate) ||
    !new Dec(creditLine.amount).eq(allocAmount)
  ) {
    return { ok: false, cause: 'malformed_history' };
  }
  if (
    !debitTake.gt(0) ||
    !new Dec(debitLine.debitNpr).isZero() ||
    debitLine.openItemId !== debitItem.id ||
    !partyMatchesItem(debitLine, debitItem.side, partyId) ||
    debitLine.currency !== debitItem.currency ||
    !new Dec(debitLine.fxRate).eq(debitItem.fxRate) ||
    !new Dec(debitLine.amount).eq(allocAmount)
  ) {
    return { ok: false, cause: 'malformed_history' };
  }

  let totalDebits = new Dec(0);
  let totalCredits = new Dec(0);
  let fxGain = new Dec(0);
  let fxLoss = new Dec(0);
  let hasFxGain = false;
  let hasFxLoss = false;
  for (const line of journal.lines) {
    const d = new Dec(line.debitNpr);
    const c = new Dec(line.creditNpr);
    if ((d.gt(0) && !c.isZero()) || (c.gt(0) && !d.isZero()) || (!d.gt(0) && !c.gt(0))) {
      return { ok: false, cause: 'malformed_history' };
    }
    totalDebits = totalDebits.plus(d);
    totalCredits = totalCredits.plus(c);
    if (line.componentKey === creditKey || line.componentKey === debitKey) continue;
    if (
      line.componentKey !== 'fx_gain' &&
      line.componentKey !== 'fx_loss' &&
      line.componentKey !== 'rounding'
    ) {
      return { ok: false, cause: 'malformed_history' };
    }
    if (line.currency !== 'NPR' || !new Dec(line.fxRate).eq(1) || !new Dec(line.amount).isZero()) {
      return { ok: false, cause: 'malformed_history' };
    }
    if (line.componentKey === 'fx_gain') {
      if (!c.gt(0)) return { ok: false, cause: 'malformed_history' };
      hasFxGain = true;
      fxGain = fxGain.plus(c);
    }
    if (line.componentKey === 'fx_loss') {
      if (!d.gt(0)) return { ok: false, cause: 'malformed_history' };
      hasFxLoss = true;
      fxLoss = fxLoss.plus(d);
    }
  }
  if (!totalDebits.gt(0) || !totalDebits.eq(totalCredits) || !totalDebits.eq(journal.totalNpr)) {
    return { ok: false, cause: 'malformed_history' };
  }

  const kind = fxPostingKind(debitItem.fxRate, creditItem.fxRate, debitTake, creditTake);
  const diff = creditTake.minus(debitTake).abs();
  if (kind === 'gain') {
    if (!hasFxGain || hasFxLoss || !fxGain.eq(diff)) {
      return { ok: false, cause: 'malformed_history' };
    }
  } else if (kind === 'loss') {
    if (!hasFxLoss || hasFxGain || !fxLoss.eq(diff)) {
      return { ok: false, cause: 'malformed_history' };
    }
  } else if (hasFxGain || hasFxLoss) {
    return { ok: false, cause: 'malformed_history' };
  }

  return {
    ok: true,
    consumption: {
      v: 1,
      debitNpr: debitTake.toFixed(2),
      creditNpr: creditTake.toFixed(2),
    },
  };
}

function journalsAreExactSwap(orig: PostedJournalFact, rev: PostedJournalFact): boolean {
  if (!new Dec(orig.totalNpr).eq(rev.totalNpr)) return false;
  if (orig.lines.length !== rev.lines.length) return false;
  for (let i = 0; i < orig.lines.length; i += 1) {
    const a = orig.lines[i]!;
    const b = rev.lines[i]!;
    if (
      a.glAccountId !== b.glAccountId ||
      !new Dec(a.debitNpr).eq(b.creditNpr) ||
      !new Dec(a.creditNpr).eq(b.debitNpr) ||
      a.currency !== b.currency ||
      !new Dec(a.amount).eq(b.amount) ||
      !new Dec(a.fxRate).eq(b.fxRate) ||
      a.componentKey !== b.componentKey ||
      a.customerPartyId !== b.customerPartyId ||
      a.vendorPartyId !== b.vendorPartyId ||
      a.openItemId !== b.openItemId
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Extract one authoritative pair from posted journals across generations and revisions.
 * Correction mirrors are excluded from consumption after verifying they reverse an original in the
 * same generation. Conflicting generations, incomplete lines, invalid reversals or snapshot mismatch refuse.
 */
export function extractAuthoritativeJournalTake(input: {
  allocId: string;
  allocEventId: string;
  allocAmount: string;
  debitItem: LegacyOpenItem;
  creditItem: LegacyOpenItem;
  journals: readonly PostedJournalFact[];
  reversal?: { id: string; eventId: string; journals: readonly PostedJournalFact[] };
  snapshot?: AllocationConsumption;
}): AuthoritativeJournalResult {
  const { allocId, allocEventId, debitItem, creditItem, journals, reversal, snapshot } = input;
  const partyId =
    debitItem.side === 'receivable' ? debitItem.customerPartyId : debitItem.vendorPartyId;
  const creditPartyId =
    creditItem.side === 'receivable' ? creditItem.customerPartyId : creditItem.vendorPartyId;
  if (
    debitItem.side !== creditItem.side ||
    debitItem.currency !== creditItem.currency ||
    partyId === null ||
    partyId !== creditPartyId
  ) {
    return { status: 'error', cause: 'malformed_history' };
  }
  const allocAmount = parseMoneyString(input.allocAmount);
  if (allocAmount === null || !allocAmount.gt(0)) {
    return { status: 'error', cause: 'malformed_history' };
  }

  for (const j of journals) {
    if (
      j.postingEventId !== allocEventId ||
      j.sourceType !== 'allocation' ||
      j.sourceId !== allocId
    ) {
      return { status: 'error', cause: 'conflicting_postings' };
    }
  }

  const originals = journals.filter(
    (j) => j.reversesJournalId === null && j.journalType !== 'reversal',
  );
  const mirrors = journals.filter(
    (j) => j.reversesJournalId !== null || j.journalType === 'reversal',
  );

  if (originals.length === 0) {
    if (mirrors.length > 0 || (reversal !== undefined && reversal.journals.length > 0)) {
      return { status: 'error', cause: 'conflicting_postings' };
    }
    return { status: 'none' };
  }

  let canonical: AllocationConsumption | undefined;
  for (const orig of originals) {
    const extracted = extractPairFromJournal(orig, allocAmount, debitItem, creditItem, partyId);
    if (!extracted.ok) return { status: 'error', cause: extracted.cause };
    if (canonical === undefined) {
      canonical = extracted.consumption;
    } else if (
      canonical.debitNpr !== extracted.consumption.debitNpr ||
      canonical.creditNpr !== extracted.consumption.creditNpr
    ) {
      return { status: 'error', cause: 'conflicting_postings' };
    }
  }

  const originalById = new Map(originals.map((o) => [o.id, o]));
  for (const mirror of mirrors) {
    if (mirror.journalType !== 'reversal' || mirror.reversesJournalId === null) {
      return { status: 'error', cause: 'conflicting_postings' };
    }
    const orig = originalById.get(mirror.reversesJournalId);
    if (
      orig === undefined ||
      orig.generation !== mirror.generation ||
      !journalsAreExactSwap(orig, mirror)
    ) {
      return { status: 'error', cause: 'conflicting_postings' };
    }
  }

  if (reversal !== undefined) {
    for (const rj of reversal.journals) {
      if (
        rj.postingEventId !== reversal.eventId ||
        rj.sourceType !== 'allocation' ||
        rj.sourceId !== reversal.id ||
        rj.journalType !== 'reversal' ||
        rj.reversesJournalId === null
      ) {
        return { status: 'error', cause: 'conflicting_postings' };
      }
      const orig = originalById.get(rj.reversesJournalId);
      if (
        orig === undefined ||
        orig.generation !== rj.generation ||
        !journalsAreExactSwap(orig, rj)
      ) {
        return { status: 'error', cause: 'conflicting_postings' };
      }
    }
  }

  if (
    snapshot !== undefined &&
    (snapshot.debitNpr !== canonical!.debitNpr || snapshot.creditNpr !== canonical!.creditNpr)
  ) {
    return { status: 'error', cause: 'conflicting_postings' };
  }

  return { status: 'ok', consumption: canonical! };
}

export interface LegacyAuditAnchor {
  count: number;
  valid: boolean;
  chainMonth: string | null;
  seq: string | null;
}

export interface LegacyAllocationFact {
  id: string;
  debitItemId: string;
  creditItemId: string;
  amount: string;
  reversesAllocationId: string | null;
  isOffset: boolean;
  event: { id: string; payload: unknown } | null;
  auditAnchor: LegacyAuditAnchor;
  postedResult: AuthoritativeJournalResult;
}

function replaySidePrefix(
  item: LegacyOpenItem,
  side: 'debit' | 'credit',
  prefix: readonly LegacyAllocationFact[],
): { ok: true; open: { amount: Dec; npr: Dec } } | { ok: false; cause: UnresolvedReason } {
  const itemAmount = new Dec(item.amount);
  const itemNpr = new Dec(item.amountNpr);
  let open = { amount: itemAmount, npr: itemNpr };
  const taken = new Map<string, { amount: Dec; npr: Dec }>();

  for (const row of prefix) {
    const touches = side === 'debit' ? row.debitItemId === item.id : row.creditItemId === item.id;
    if (!touches) continue;
    if (row.reversesAllocationId === null) {
      const amount = new Dec(row.amount);
      if (!amount.gt(0) || amount.gt(open.amount)) {
        return { ok: false, cause: 'malformed_history' };
      }
      let takeNpr: Dec;
      if (row.postedResult.status === 'ok') {
        takeNpr = new Dec(
          side === 'debit'
            ? row.postedResult.consumption.debitNpr
            : row.postedResult.consumption.creditNpr,
        );
      } else {
        try {
          takeNpr = allocationFx(amount, item.fxRate, item.fxRate, { item: open }).arCredit;
        } catch {
          return { ok: false, cause: 'malformed_history' };
        }
      }
      if (takeNpr.isNegative() || takeNpr.gt(open.npr)) {
        return { ok: false, cause: 'malformed_history' };
      }
      open = { amount: open.amount.minus(amount), npr: open.npr.minus(takeNpr) };
      if (open.amount.isZero() && !open.npr.isZero()) {
        return { ok: false, cause: 'malformed_history' };
      }
      taken.set(row.id, { amount, npr: takeNpr });
    } else {
      const back = taken.get(row.reversesAllocationId);
      if (back === undefined) return { ok: false, cause: 'malformed_history' };
      const revAmount = new Dec(row.amount);
      if (!revAmount.negated().eq(back.amount)) {
        return { ok: false, cause: 'malformed_history' };
      }
      open = { amount: open.amount.plus(back.amount), npr: open.npr.plus(back.npr) };
      if (open.amount.gt(itemAmount) || open.npr.gt(itemNpr)) {
        return { ok: false, cause: 'malformed_history' };
      }
    }
  }
  return { ok: true, open };
}

function compareChainAnchor(a: LegacyAllocationFact, b: LegacyAllocationFact): number {
  const monthA = a.auditAnchor.chainMonth!;
  const monthB = b.auditAnchor.chainMonth!;
  if (monthA < monthB) return -1;
  if (monthA > monthB) return 1;
  const seqA = BigInt(a.auditAnchor.seq!);
  const seqB = BigInt(b.auditAnchor.seq!);
  return seqA < seqB ? -1 : seqA > seqB ? 1 : 0;
}

/**
 * Resolve one unposted legacy allocation from complete audit insertion order, authoritative posted
 * takes and the version boundary on both items. Posted takes on the target itself always win.
 */
export function resolveLegacyAllocationTake(input: {
  targetId: string;
  debitItem: LegacyOpenItem;
  creditItem: LegacyOpenItem;
  relatedAllocations: readonly LegacyAllocationFact[];
}): { ok: true; consumption: AllocationConsumption } | { ok: false; cause: UnresolvedReason } {
  const { targetId, debitItem, creditItem, relatedAllocations } = input;
  const target = relatedAllocations.find((row) => row.id === targetId);
  if (target === undefined || target.reversesAllocationId !== null) {
    return { ok: false, cause: 'malformed_history' };
  }
  if (target.postedResult.status === 'error') {
    return { ok: false, cause: target.postedResult.cause };
  }
  if (target.postedResult.status === 'ok') {
    return { ok: true, consumption: target.postedResult.consumption };
  }

  for (const row of relatedAllocations) {
    if (
      row.auditAnchor.count !== 1 ||
      !row.auditAnchor.valid ||
      row.auditAnchor.chainMonth === null ||
      row.auditAnchor.seq === null ||
      !/^\d+$/.test(row.auditAnchor.seq)
    ) {
      return { ok: false, cause: 'legacy_order_unproven' };
    }
  }

  const ordered = [...relatedAllocations].sort(compareChainAnchor);
  for (let i = 1; i < ordered.length; i += 1) {
    if (compareChainAnchor(ordered[i - 1]!, ordered[i]!) === 0) {
      return { ok: false, cause: 'legacy_order_unproven' };
    }
  }

  const targetIndex = ordered.findIndex((row) => row.id === targetId);
  const prefix = ordered.slice(0, targetIndex);

  for (const row of prefix) {
    if (row.event === null) return { ok: false, cause: 'malformed_history' };
    const binding =
      row.reversesAllocationId === null
        ? validateAllocationEventPayload(row.event.payload, row, debitItem.currency)
        : validateReversalEventPayload(
            row.event.payload,
            { ...row, reversesAllocationId: row.reversesAllocationId },
            debitItem.currency,
          );
    if (!binding.ok) return { ok: false, cause: binding.cause };
    if (binding.hasConsumption) return { ok: false, cause: 'mixed_version_history' };
    if (row.postedResult.status === 'error') return { ok: false, cause: row.postedResult.cause };
  }

  const debitPrefix = replaySidePrefix(debitItem, 'debit', prefix);
  if (!debitPrefix.ok) return debitPrefix;
  const creditPrefix = replaySidePrefix(creditItem, 'credit', prefix);
  if (!creditPrefix.ok) return creditPrefix;

  const targetAmount = new Dec(target.amount);
  let fx: ReturnType<typeof allocationFx>;
  try {
    fx = allocationFx(targetAmount, debitItem.fxRate, creditItem.fxRate, {
      item: debitPrefix.open,
      payment: creditPrefix.open,
    });
  } catch {
    return { ok: false, cause: 'malformed_history' };
  }
  if (
    (targetAmount.eq(debitPrefix.open.amount) && !fx.arCredit.eq(debitPrefix.open.npr)) ||
    (targetAmount.eq(creditPrefix.open.amount) && !fx.advanceDebit.eq(creditPrefix.open.npr))
  ) {
    return { ok: false, cause: 'malformed_history' };
  }

  return {
    ok: true,
    consumption: {
      v: 1,
      debitNpr: fx.arCredit.toFixed(2),
      creditNpr: fx.advanceDebit.toFixed(2),
    },
  };
}
