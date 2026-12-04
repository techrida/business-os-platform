import {
  isChecklistComplete,
  ReviewVerificationBodySchema,
  VERIFICATION_STATUSES,
  type ChecklistItem,
  type DocumentVersionDto,
  type ReviewVerificationBody,
  type VerificationCaseDto,
  type VerificationStatus,
} from '@bos/contracts';

/**
 * Pure helpers for the customer and KYB screens. Server-side use (it imports the contracts'
 * runtime); Client Components get the answers as props.
 */

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a GUID: checked before an id from the URL goes into an API path. */
export function isGuid(value: string): boolean {
  return GUID.test(value);
}

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'error';

export const CHECKLIST_LABEL: Record<ChecklistItem['key'], string> = {
  registration_certificate: 'Company registration certificate',
  pan_vat_certificate: 'PAN or VAT certificate',
  authorised_signatory_id: 'Authorised signatory ID',
  address_proof: 'Proof of address',
  other: 'Other supporting document',
  // Vendor cases (P4 K3); the customer screens never list these.
  pan_certificate: 'PAN certificate',
  vat_certificate: 'VAT certificate',
  company_registration: 'Company registration',
  tax_clearance: 'Tax clearance certificate',
  bank_proof: 'Bank account proof',
  proprietor_citizenship: 'Proprietor citizenship ID',
  foreign_registration: 'Foreign registration document',
};

export const CHECKLIST_STATUS: Record<ChecklistItem['status'], { tone: BadgeTone; text: string }> =
  {
    missing: { tone: 'neutral', text: 'Missing' },
    provided: { tone: 'info', text: 'Provided, not reviewed' },
    accepted: { tone: 'success', text: 'Accepted' },
    rejected: { tone: 'error', text: 'Rejected' },
  };

export const VERIFICATION_STATUS_LABEL: Record<
  VerificationStatus,
  { tone: BadgeTone; text: string }
> = {
  draft: { tone: 'neutral', text: 'Draft' },
  submitted: { tone: 'warning', text: 'Awaiting review' },
  approved: { tone: 'success', text: 'Verified' },
  rejected: { tone: 'error', text: 'Rejected' },
  expired: { tone: 'neutral', text: 'Expired' },
  withdrawn: { tone: 'neutral', text: 'Withdrawn' },
};

export interface ChecklistProgress {
  accepted: number;
  required: number;
  complete: boolean;
}

/** How many required items are accepted, and whether acceptance is complete. */
export function checklistProgress(items: readonly ChecklistItem[]): ChecklistProgress {
  const required = items.filter((i) => i.required);
  return {
    accepted: required.filter((i) => i.status === 'accepted').length,
    required: required.length,
    complete: isChecklistComplete(items),
  };
}

/** Scan evidence is read server-side; unavailable evidence must never enable approval. */
export type ApprovalFile = { status: DocumentVersionDto['status'] } | null | 'unavailable';
export type ApprovalFiles = ReadonlyMap<string, ApprovalFile>;

/** Match the API: newest non-rejected version, even when currentVersionId points at an older clean file. */
export function approvalFile(
  versions: readonly (Pick<DocumentVersionDto, 'version' | 'status'> & { id?: string })[],
  boundVersionId?: string,
): ApprovalFile {
  if (boundVersionId) return versions.find((v) => v.id === boundVersionId) ?? null;
  return (
    versions.filter((v) => v.status !== 'rejected').sort((a, b) => b.version - a.version)[0] ?? null
  );
}

/** Explain the current case gate, including pending row decisions and unavailable evidence. */
export function approvalProblems(
  c: Pick<VerificationCaseDto, 'status' | 'checklist' | 'reviewPolicy' | 'approvalBlockedReason'>,
  files: ApprovalFiles = new Map(),
): string[] {
  if (c.status !== 'submitted') return ['Only a case awaiting review can be approved.'];
  if (c.reviewPolicy === 'document_review_v1' && c.approvalBlockedReason === null) return [];
  if (!c.checklist.some((item) => item.required)) {
    return ['Approval requires at least one required document.'];
  }
  const problems = c.checklist.flatMap((item) => {
    const label = CHECKLIST_LABEL[item.key];
    if (
      item.required &&
      (item.documentId === null || !['provided', 'accepted'].includes(item.status))
    ) {
      return [
        `${label}: a required document is missing or rejected. Reject the case to request a replacement.`,
      ];
    }
    if (item.documentId === null) return [];
    const file = files.get(item.documentId);
    if (file === undefined || file === null || file === 'unavailable') {
      return [`${label}: file or scan details are unavailable. Reload to check again.`];
    }
    switch (file.status) {
      case 'clean':
        return c.reviewPolicy === 'document_review_v1' && item.status !== 'accepted'
          ? [`${label}: needs approval.`]
          : [];
      case 'quarantined':
      case 'awaiting_content':
        return [`${label}: the scan is pending.`];
      default:
        return [
          `${label}: the file did not pass its scan. Reject the case to request a replacement.`,
        ];
    }
  });
  return problems.length || !c.approvalBlockedReason ? problems : [c.approvalBlockedReason];
}

export function approveBlockedReason(
  c: Pick<VerificationCaseDto, 'status' | 'checklist' | 'reviewPolicy' | 'approvalBlockedReason'>,
  files: ApprovalFiles = new Map(),
): string | null {
  return approvalProblems(c, files)[0] ?? null;
}

export function canApprove(
  c: Pick<VerificationCaseDto, 'status' | 'checklist' | 'reviewPolicy' | 'approvalBlockedReason'>,
  files: ApprovalFiles = new Map(),
): boolean {
  return approveBlockedReason(c, files) === null;
}

/** A submitted case can always be rejected, whatever its checklist says. */
export function canReject(c: Pick<VerificationCaseDto, 'status'>): boolean {
  return c.status === 'submitted';
}

/** The queue's status filter from `?status=` (repeatable). Unknown values are dropped; none means all cases. */
export function parseStatusFilters(raw: string | string[] | undefined): VerificationStatus[] {
  const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return [...new Set(values)].filter((v): v is VerificationStatus =>
    (VERIFICATION_STATUSES as readonly string[]).includes(v),
  );
}

export type DecisionParse =
  | { ok: true; data: ReviewVerificationBody }
  | { ok: false; commentError: string }
  | { ok: false; formError: true };

const REASON_PROMPT = {
  approve: 'Say why you are approving. The reason is kept in the audit trail.',
  reject: 'Say why you are rejecting. The reason is kept in the audit trail.',
} as const;

/**
 * Checks the decision form. The brief asks for a reason on approve and on reject; the contract
 * requires one only on reject, so this is stricter on approve on purpose (the reason is the
 * audit trail of who vouched for the customer). `formError` means the form itself was tampered
 * with or is stale, not that the person typed something wrong.
 */
export function parseDecision(raw: {
  decision: string;
  comment: string;
  expectedVersion: string;
}): DecisionParse {
  if (raw.decision !== 'approve' && raw.decision !== 'reject')
    return { ok: false, formError: true };
  const comment = raw.comment.trim();
  if (comment === '') return { ok: false, commentError: REASON_PROMPT[raw.decision] };
  if (comment.length > 2000) {
    return { ok: false, commentError: 'The reason is too long. The limit is 2,000 characters.' };
  }
  const parsed = ReviewVerificationBodySchema.safeParse({
    decision: raw.decision,
    comment,
    expectedVersion: Number(raw.expectedVersion),
  });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, formError: true };
}

/** A customer's name, or an explicit unavailable state when it cannot be read. */
export function customerLabel(
  customer: { legalName: string; number: string } | undefined,
  _partyId?: string,
): string {
  if (customer !== undefined) return customer.legalName;
  return 'Customer name unavailable';
}
