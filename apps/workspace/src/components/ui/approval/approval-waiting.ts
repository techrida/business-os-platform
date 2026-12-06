import type { ApprovalRequestDto, ApprovalStepDto } from '@bos/contracts';

/** Resolve step labels from the authorized request. */
function stepWho(step: ApprovalStepDto, names: Map<string, string>): string {
  if (step.assigneeUserId)
    return names.get(step.assigneeUserId.toLowerCase()) ?? 'Approver name unavailable';
  if (step.kind === 'role' && step.roleKey) return `Anyone with the ${step.roleKey} role`;
  if (step.kind === 'group' && step.groupId)
    return step.groupName ?? 'Approval group name unavailable';
  if (step.kind === 'user' && step.userId)
    return names.get(step.userId.toLowerCase()) ?? 'Approver name unavailable';
  return `Step ${step.seq}`;
}

/**
 * `: step 1 of 2, an eligible approver with the accountant role` for the one active step; '' when no single step is
 * active. Copied from the Inbox detail page (apps/workspace/src/app/(app)/inbox/[id]/page.tsx:51-73), which keeps its
 * own copy.
 */
export function waitingOn(
  steps: readonly ApprovalStepDto[],
  people: ApprovalRequestDto['people'],
): string {
  const names = new Map((people ?? []).map((p) => [p.userId.toLowerCase(), p.name] as const));
  const active = steps.filter((step) => step.status === 'active');
  if (active.length !== 1) return '';
  const step = active[0]!;
  const who =
    !step.assigneeUserId && step.kind === 'role' && step.roleKey
      ? `an eligible approver with the ${step.roleKey} role`
      : stepWho(step, names);
  return `: step ${step.seq} of ${steps.length}, ${who}`;
}
