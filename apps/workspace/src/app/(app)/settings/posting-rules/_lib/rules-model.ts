import {
  GL_ACCOUNT_ROLES,
  type Condition,
  type GlAccountDto,
  type PostingRuleDto,
  type PostingRuleInput,
  type PostingRuleSetDto,
  type PostingRuleSetStatus,
} from '@bos/contracts';

export function activeSet(sets: readonly PostingRuleSetDto[]): PostingRuleSetDto | null {
  return (
    sets
      .filter((set) => set.status === 'active')
      .sort((a, b) => {
        const dateOrder = (b.effectiveFrom ?? '').localeCompare(a.effectiveFrom ?? '');
        return dateOrder || b.version - a.version;
      })[0] ?? null
  );
}

export function openSet(sets: readonly PostingRuleSetDto[]): PostingRuleSetDto | null {
  return sets.find((set) => set.status === 'draft' || set.status === 'pending_approval') ?? null;
}

export function shownSet(
  sets: readonly PostingRuleSetDto[],
  requestedId: string | undefined,
): PostingRuleSetDto | null {
  const requested =
    requestedId === undefined ? undefined : sets.find((set) => set.id === requestedId);
  if (requested !== undefined) return requested;
  const openDraft = openSet(sets);
  if (openDraft?.status === 'draft') return openDraft;
  return activeSet(sets) ?? sets[0] ?? null;
}

export function ruleEventTypes(rules: readonly PostingRuleDto[]): string[] {
  return [...new Set(rules.map((rule) => rule.eventType))].sort(
    (a, b) => eventTypeLabel(a).localeCompare(eventTypeLabel(b)) || a.localeCompare(b),
  );
}

export function rulesOf(rules: readonly PostingRuleDto[], eventType: string): PostingRuleDto[] {
  return rules
    .filter((rule) => rule.eventType === eventType)
    .sort((a, b) => a.componentKey.localeCompare(b.componentKey) || a.lineNo - b.lineNo);
}

export function eventTypeLabel(eventType: string): string {
  const parts = eventType.split('.');
  const label = (parts.length === 3 ? parts.slice(1) : parts).join(' ').replaceAll('_', ' ');
  return label.length === 0 ? label : label[0]!.toUpperCase() + label.slice(1);
}

export function accountText(
  rule: Pick<PostingRuleDto, 'accountSource' | 'roleKey' | 'linkPurpose' | 'glAccountId'>,
  accounts: ReadonlyMap<string, { code: string; name: string }>,
): string {
  if (rule.accountSource === 'role') {
    return `Role: ${GL_ACCOUNT_ROLES.find((role) => role.key === rule.roleKey)?.label ?? rule.roleKey ?? ''}`;
  }
  if (rule.accountSource === 'link') {
    return `Linked ${(rule.linkPurpose ?? '').replaceAll('_', ' ')} account`;
  }
  const account = rule.glAccountId === null ? undefined : accounts.get(rule.glAccountId ?? '');
  return account === undefined
    ? `Account ${(rule.glAccountId ?? '').slice(0, 8)}`
    : `${account.code} ${account.name}`;
}

function conditionPart(condition: Condition, nested: boolean): string {
  if ('field' in condition) return `${condition.field} ${condition.op} ${String(condition.value)}`;
  const isAll = 'all' in condition;
  const parts = isAll ? condition.all : condition.any;
  const text = parts.map((part) => conditionPart(part, true)).join(isAll ? ' and ' : ' or ');
  return !isAll && nested ? `(${text})` : text;
}

export function conditionText(condition: Condition | null | undefined): string {
  return condition === null || condition === undefined ? 'Always' : conditionPart(condition, false);
}

export function toRuleInput(rule: PostingRuleDto): PostingRuleInput {
  const roleKey = GL_ACCOUNT_ROLES.find((role) => role.key === rule.roleKey)?.key;
  const account =
    rule.accountSource === 'role' && roleKey !== undefined
      ? { roleKey }
      : rule.accountSource === 'link' && rule.linkPurpose !== null
        ? { linkPurpose: rule.linkPurpose }
        : rule.accountSource === 'fixed' && rule.glAccountId !== null
          ? { glAccountId: rule.glAccountId }
          : {};
  return {
    eventType: rule.eventType,
    componentKey: rule.componentKey,
    lineNo: rule.lineNo,
    side: rule.side,
    accountSource: rule.accountSource,
    ...account,
    ...(rule.condition === null ? {} : { condition: rule.condition }),
    carryDimensions: [...rule.carryDimensions],
    ...(rule.memoTemplate === null ? {} : { memoTemplate: rule.memoTemplate }),
  };
}

export function accountMap(
  accounts: readonly GlAccountDto[],
): Map<string, { code: string; name: string }> {
  return new Map(accounts.map(({ id, code, name }) => [id, { code, name }]));
}

export function postableAccounts(
  accounts: readonly GlAccountDto[],
): { id: string; code: string; name: string }[] {
  return accounts
    .filter((account) => account.isPostable && account.status === 'active')
    .map(({ id, code, name }) => ({ id, code, name }))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export const STATUS_LABEL: Record<PostingRuleSetStatus, string> = {
  draft: 'Draft',
  pending_approval: 'Waiting for approval',
  active: 'Active',
  retired: 'Retired',
};

export const SIDE_LABEL: Record<'debit' | 'credit', string> = {
  debit: 'Debit',
  credit: 'Credit',
};
