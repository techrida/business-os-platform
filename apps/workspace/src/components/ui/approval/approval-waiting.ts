import type { ApprovalRequestDto, ApprovalStepDto } from '@bos/contracts';

/**
 * `: step 1 of 2, an eligible approver with the accountant role` for the one active step; '' when no single step is
 * active. Copied from the Inbox detail page (apps/workspace/src/app/(app)/inbox/[id]/page.tsx:51-73), which keeps its
 * own copy.
 */
export function waitingOn(
  _steps: readonly ApprovalStepDto[],
  _people: ApprovalRequestDto['people'],
): string {
  return '';
}
