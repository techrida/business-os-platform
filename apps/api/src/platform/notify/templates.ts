// Email templates: turns a template name plus a few plain values into { subject, text, html }.
// Serves the Security NFR (Non-Functional Requirement: a measurable quality target): an email is read in
// places we do not control, so it never carries a secret, a token or a file link. The rules are enforced
// here in code, not left to each caller:
//   - only the variables a template lists are used, and any key that looks like a secret is refused;
//   - every value is HTML-escaped (and stripped of line breaks, so it cannot add a header or a fake line);
//   - the only link is built from config, never from input: WORKSPACE_PUBLIC_URL for staff emails or
//     PORTAL_PUBLIC_URL for customer emails, plus a path from that template's own short list. Both need
//     a login to open;
//   - no attachment, ever (ADR 0023: email a portal link, never a file). A rendered email is only
//     { subject, text, html }, and assertSafeEmail refuses any other key, any image or file reference
//     and any host other than the one the template links to. The one exception is the company logo (R6Q20): a
//     single <img> whose address renderEmail builds itself, on the same host as the link, from the tenant
//     id (buildLogoUrl). assertSafeEmail accepts that exact tag and no other.
// Keep the wording short and neutral: the email says "something needs you", the workspace shows the detail.

import { formatCustomerDate } from '@bos/locale';

/** Every email the platform can send. Mirrors the union in the P1 plan, section 6.2. */
export const EMAIL_TEMPLATES = [
  'approval.pending',
  'approval.reminder',
  'approval.escalated',
  'approval.decided',
  'approval.blocked',
  'document.infected',
  'outbox.dead_letter',
  // P2 (kernel gap M15). The next three go to staff and link to the workspace.
  'quotation.accepted',
  'crm.assigned',
  'crm.follow_up_digest',
  // Customer-facing: these link to the portal, and need PORTAL_PUBLIC_URL.
  'quotation.sent',
  'quotation.expiring',
  'quotation.expired',
  'portal.invite',
  // P7 People (H01): staff notices that link to the workspace. Only a name, a document number and a link.
  'people.record.incomplete',
  'people.document.expiring',
  'people.calendar.republished',
  'people.leave.cancel_requested',
  'people.advance.settlement_due',
  'people.advance.overdue',
  'people.checkin.photo_missing',
  'people.register.locked',
  'people.review.phase_opened',
  'people.review.reminder',
  'people.review.released',
  // P7 Finance (F00, sent by F31): staff only, links to the workspace. No amount and no attachment.
  'payroll.payslip_ready',
  // User invite approval (employee invite beyond the caller's permissions). Staff only; links to the workspace.
  'users.invite_approval_needed',
  'users.invite_approval_decided',
  // P7 Supply. The first four go to vendors and link to the vendor portal; inventory.reorder goes to staff.
  'procurement.rfq_invited',
  'procurement.po_issued',
  'procurement.po_amended',
  'procurement.po_ack_reminder',
  'inventory.reorder',
  // Commercial P7 (C00, names/commercial/keys.md section 5.2). The first three go to the customer and link to the portal.
  // `contract.signing_code` is rendered and sent only by C16's dedicated send path, never through the outbox
  // (names/LEAD-RULINGS.md section D): the code is never stored in plain text.
  'contract.signing_requested',
  'contract.signing_reminder',
  'contract.signing_code',
  // Staff: link to the workspace.
  'contract.completed',
  'contract.declined',
  // Customer: link to the portal.
  'invoice.reminder',
  'payment.rejected',
  'payment.received',
] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

/**
 * The variables each template reads. A caller passing another key has it ignored (never rendered), so a
 * new field cannot reach an inbox until someone adds it here and reviews the wording.
 * `linkPath` is on every template: a workspace path such as /inbox/<id> (see buildLink).
 */
export const EMAIL_TEMPLATE_VARS = {
  'approval.pending': ['documentNumber', 'documentType', 'requesterName', 'linkPath'],
  'approval.reminder': ['documentNumber', 'documentType', 'requesterName', 'linkPath'],
  'approval.escalated': [
    'documentNumber',
    'documentType',
    'requesterName',
    'escalatedFromName',
    'linkPath',
  ],
  'approval.decided': ['documentNumber', 'documentType', 'decision', 'deciderName', 'linkPath'],
  'approval.blocked': ['documentNumber', 'documentType', 'reason', 'linkPath'],
  'document.infected': ['filename', 'linkPath'],
  'outbox.dead_letter': ['failedTemplate', 'attempts', 'linkPath'],
  'quotation.accepted': ['quotationNumber', 'customerName', 'linkPath'],
  'crm.assigned': ['entityType', 'entityName', 'assignerName', 'linkPath'],
  'crm.follow_up_digest': ['dueCount', 'overdueCount', 'linkPath'],
  'quotation.sent': ['quotationNumber', 'customerName', 'validUntil', 'linkPath'],
  'quotation.expiring': ['quotationNumber', 'customerName', 'validUntil', 'linkPath'],
  'quotation.expired': ['quotationNumber', 'customerName', 'validUntil', 'linkPath'],
  'portal.invite': ['customerName', 'linkPath'],
  'people.record.incomplete': ['employeeName', 'linkPath'],
  'people.document.expiring': ['employeeName', 'linkPath'],
  'people.calendar.republished': ['actorName', 'linkPath'],
  'people.leave.cancel_requested': ['actorName', 'documentNumber', 'linkPath'],
  'people.advance.settlement_due': ['documentNumber', 'linkPath'],
  'people.advance.overdue': ['employeeName', 'documentNumber', 'linkPath'],
  'people.checkin.photo_missing': ['linkPath'],
  'people.register.locked': ['actorName', 'documentNumber', 'linkPath'],
  'people.review.phase_opened': ['actorName', 'linkPath'],
  'people.review.reminder': ['linkPath'],
  'people.review.released': ['actorName', 'linkPath'],
  'payroll.payslip_ready': ['periodName', 'linkPath'],
  'users.invite_approval_needed': ['personName', 'requesterName', 'linkPath'],
  'users.invite_approval_decided': ['personName', 'decision', 'deciderName', 'reason', 'linkPath'],
  'procurement.rfq_invited': ['rfqNumber', 'buyerName', 'deadline', 'linkPath'],
  'procurement.po_issued': ['poNumber', 'buyerName', 'linkPath'],
  'procurement.po_amended': ['poNumber', 'buyerName', 'versionNo', 'linkPath'],
  'procurement.po_ack_reminder': ['poNumber', 'buyerName', 'issuedOn', 'linkPath'],
  'inventory.reorder': [
    'itemCode',
    'itemName',
    'warehouseName',
    'available',
    'minQuantity',
    'linkPath',
  ],
  'contract.signing_requested': ['contractNumber', 'companyName', 'expiresOn', 'linkPath'],
  'contract.signing_reminder': ['contractNumber', 'companyName', 'expiresOn', 'linkPath'],
  'contract.signing_code': ['contractNumber', 'code', 'validMinutes', 'linkPath'],
  'contract.completed': ['contractNumber', 'customerName', 'linkPath'],
  'contract.declined': ['contractNumber', 'customerName', 'reason', 'linkPath'],
  'invoice.reminder': [
    'customerName',
    'invoiceCount',
    'invoiceNumbers',
    'totalDue',
    'oldestDueDate',
    'linkPath',
  ],
  'payment.rejected': ['paymentReference', 'amount', 'reason', 'linkPath'],
  'payment.received': ['paymentReference', 'amount', 'linkPath'],
} as const satisfies Record<EmailTemplate, readonly string[]>;

export type EmailVars = Readonly<Record<string, string | undefined>>;
export type RenderedEmail = { subject: string; text: string; html: string };

/** A template, a variable or a link broke a rule above. Thrown at enqueue time, so the bug shows in the caller. */
export class EmailTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmailTemplateError';
  }
}

/** What an absent or empty variable turns into, so a half-filled caller still produces a sensible email. */
const NEUTRAL_DEFAULTS: Readonly<Record<string, string>> = {
  documentNumber: 'a document',
  documentType: 'document',
  requesterName: 'a colleague',
  deciderName: 'an approver',
  escalatedFromName: 'the assigned approver',
  decision: 'updated',
  reason: 'open the request for details',
  filename: 'a file',
  failedTemplate: 'an email',
  attempts: 'several',
  quotationNumber: 'for your request',
  customerName: 'your organization',
  validUntil: 'the date shown in the portal',
  entityType: 'record',
  entityName: 'a record',
  assignerName: 'a colleague',
  dueCount: '0',
  overdueCount: '0',
  employeeName: 'an employee',
  personName: 'a new colleague',
  actorName: 'a colleague',
  rfqNumber: 'shown in the portal',
  buyerName: 'a buyer',
  deadline: 'the date shown in the portal',
  poNumber: 'shown in the portal',
  versionNo: 'new',
  issuedOn: 'the date shown in the portal',
  itemCode: 'An item',
  itemName: 'below its minimum',
  warehouseName: 'a warehouse',
  available: 'too little',
  minQuantity: 'shown on the reorder page',
  contractNumber: 'shared with you',
  companyName: 'the company',
  expiresOn: 'the date shown in the portal',
  code: 'not included: ask for a new code in the portal',
  validMinutes: 'a few',
  invoiceCount: 'several',
  invoiceNumbers: 'listed in the portal',
  totalDue: 'shown in the portal',
  oldestDueDate: 'the date shown in the portal',
  paymentReference: 'you sent',
  amount: 'the amount shown in the portal',
};

/** Keys that must never travel in an email variable, whatever the template. */
const FORBIDDEN_KEY = /token|secret|password|signature/i;

/** Long values (a pasted comment, a filename) are cut so an email stays a notice, not a document. */
const MAX_VALUE_LENGTH = 200;

type LinkBase = 'workspace' | 'portal';

const APPROVAL_LINK = {
  base: 'workspace',
  areas: ['inbox', 'memos'],
  fallback: '/inbox/',
} as const;
const PORTAL_QUOTATION_LINK = {
  base: 'portal',
  areas: ['quotations'],
  fallback: '/quotations/',
} as const;
const PORTAL_VENDOR_LINK = { base: 'portal', areas: ['vendor'], fallback: '/vendor/' } as const;
const PORTAL_CONTRACT_LINK = {
  base: 'portal',
  areas: ['contracts'],
  fallback: '/contracts/',
} as const;
const PORTAL_PAYMENT_LINK = {
  base: 'portal',
  areas: ['payments'],
  fallback: '/payments/',
} as const;

/**
 * Where each template's one link may point. `base` picks WORKSPACE_PUBLIC_URL (staff) or
 * PORTAL_PUBLIC_URL (customer); `areas` are the first path segments it may use; `fallback` is the path
 * used when the caller gives none. Narrow on purpose: a new area is a reviewed change here.
 */
const TEMPLATE_LINKS: Record<
  EmailTemplate,
  { base: LinkBase; areas: readonly string[]; fallback: string }
> = {
  'approval.pending': APPROVAL_LINK,
  'approval.reminder': APPROVAL_LINK,
  'approval.escalated': APPROVAL_LINK,
  // The requester opens the decided document itself: a memo, a quotation, a project (ApprovalSubject.link; the
  // project_budget subject answers /projects/<id>/budget), and from P7 a leave, expense, contract, people or /me/ page
  // (X-P10, for H12, H15, H16 and C15). The email is rendered inside act()'s transaction, so a link outside this list
  // would roll the decision back.
  'approval.decided': {
    ...APPROVAL_LINK,
    areas: [
      'inbox',
      'memos',
      'quotations',
      'projects',
      'leave',
      'expenses',
      'contracts',
      'people',
      'me',
    ],
  },
  'approval.blocked': APPROVAL_LINK,
  'document.infected': APPROVAL_LINK,
  'outbox.dead_letter': APPROVAL_LINK,
  'quotation.accepted': { base: 'workspace', areas: ['quotations'], fallback: '/quotations/' },
  // The workspace has no /crm page: work is opened on its own record (a lead, opportunity or quotation), and a
  // follow-up on a customer or contact on the follow-ups page.
  'crm.assigned': {
    base: 'workspace',
    areas: ['leads', 'opportunities', 'quotations', 'activities'],
    fallback: '/activities/',
  },
  'crm.follow_up_digest': { base: 'workspace', areas: ['activities'], fallback: '/activities/' },
  'quotation.sent': PORTAL_QUOTATION_LINK,
  'quotation.expiring': PORTAL_QUOTATION_LINK,
  'quotation.expired': PORTAL_QUOTATION_LINK,
  // The invite links to the sign-in page only: ZITADEL sends the account-activation step itself (K8),
  // so this email carries no invite token.
  'portal.invite': { base: 'portal', areas: ['sign-in'], fallback: '/sign-in/' },
  // P7 People: each notice opens its own People area; a person's own documents and reviews live under /me.
  'people.record.incomplete': { base: 'workspace', areas: ['people'], fallback: '/people/' },
  'people.document.expiring': { base: 'workspace', areas: ['people', 'me'], fallback: '/people/' },
  'people.calendar.republished': { base: 'workspace', areas: ['leave'], fallback: '/leave/' },
  'people.leave.cancel_requested': { base: 'workspace', areas: ['leave'], fallback: '/leave/' },
  'people.advance.settlement_due': {
    base: 'workspace',
    areas: ['expenses'],
    fallback: '/expenses/',
  },
  'people.advance.overdue': { base: 'workspace', areas: ['expenses'], fallback: '/expenses/' },
  'people.checkin.photo_missing': {
    base: 'workspace',
    areas: ['attendance'],
    fallback: '/attendance/',
  },
  'people.register.locked': {
    base: 'workspace',
    areas: ['payroll-inputs'],
    fallback: '/payroll-inputs/',
  },
  'people.review.phase_opened': {
    base: 'workspace',
    areas: ['performance', 'me'],
    fallback: '/performance/',
  },
  'people.review.reminder': {
    base: 'workspace',
    areas: ['performance', 'me'],
    fallback: '/performance/',
  },
  'people.review.released': {
    base: 'workspace',
    areas: ['performance', 'me'],
    fallback: '/performance/',
  },
  // The person's own payslips; the email never names an amount.
  'payroll.payslip_ready': { base: 'workspace', areas: ['me'], fallback: '/me/payslips' },
  // User invite approvals: Settings > Users, or the employee record the invite started from.
  'users.invite_approval_needed': {
    base: 'workspace',
    areas: ['settings', 'people'],
    fallback: '/settings/users',
  },
  'users.invite_approval_decided': {
    base: 'workspace',
    areas: ['settings', 'people'],
    fallback: '/settings/users',
  },
  // P7 Supply: a vendor opens the RFQ or the purchase order in the vendor portal (/vendor/rfqs/<id>,
  // /vendor/purchase-orders/<id>); staff open the reorder list.
  'procurement.rfq_invited': PORTAL_VENDOR_LINK,
  'procurement.po_issued': PORTAL_VENDOR_LINK,
  'procurement.po_amended': PORTAL_VENDOR_LINK,
  'procurement.po_ack_reminder': PORTAL_VENDOR_LINK,
  'inventory.reorder': { base: 'workspace', areas: ['inventory'], fallback: '/inventory/reorder' },
  'contract.signing_requested': PORTAL_CONTRACT_LINK,
  'contract.signing_reminder': PORTAL_CONTRACT_LINK,
  'contract.signing_code': PORTAL_CONTRACT_LINK,
  'contract.completed': { base: 'workspace', areas: ['contracts'], fallback: '/contracts/' },
  'contract.declined': { base: 'workspace', areas: ['contracts'], fallback: '/contracts/' },
  'invoice.reminder': { base: 'portal', areas: ['invoices'], fallback: '/invoices/' },
  'payment.rejected': PORTAL_PAYMENT_LINK,
  'payment.received': PORTAL_PAYMENT_LINK,
};

const WORKSPACE_AREAS = [
  'inbox',
  'memos',
  'quotations',
  'leads',
  'opportunities',
  'activities',
  // P5: a project (/projects/<id>, /projects/<id>/budget) and a handover (/handovers/<id>).
  'projects',
  'handovers',
  // P7 People pages.
  'people',
  'me',
  'leave',
  'expenses',
  'attendance',
  'performance',
  'payroll-inputs',
  // P7 Supply: the reorder list (/inventory/reorder).
  'inventory',
  // P7 Commercial: a contract (/contracts/<id>).
  'contracts',
] as const;
const PORTAL_AREAS = [
  'quotations',
  'sign-in',
  'projects',
  'vendor',
  'contracts',
  'invoices',
  'payments',
] as const;

/** /<area>/<id>: letters, digits and . _ ~ - only. No query, fragment, scheme or dot segments. */
function linkPattern(areas: readonly string[]): RegExp {
  return new RegExp(`^/(?:${areas.join('|')})/[A-Za-z0-9._~-]*(?:/[A-Za-z0-9._~-]+)*$`);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function joinLink(baseUrl: string, path: string, areas: readonly string[], what: string): string {
  if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
    throw new EmailTemplateError(`${what} must be an http(s) URL`);
  }
  if (!linkPattern(areas).test(path) || path.split('/').some((segment) => segment === '..')) {
    throw new EmailTemplateError(
      `email link path must start with ${areas.map((a) => `/${a}/`).join(' or ')}`,
    );
  }
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

/**
 * WORKSPACE_PUBLIC_URL + path. The path must be inside a login-protected workspace area (`areas` narrows
 * it further, as each template does), else it throws.
 */
export function buildLink(
  workspaceUrl: string,
  path: string,
  areas: readonly string[] = WORKSPACE_AREAS,
): string {
  return joinLink(workspaceUrl, path, areas, 'workspaceUrl');
}

/** PORTAL_PUBLIC_URL + path, for customer emails. Only the portal's own areas are accepted. */
export function buildPortalLink(
  portalUrl: string,
  path: string,
  areas: readonly string[] = PORTAL_AREAS,
): string {
  return joinLink(portalUrl, path, areas, 'portalUrl');
}

/** One line, no control characters, capped. Used for every value before it is placed in any part. */
function clean(value: string): string {
  // Cc = control characters (CR, LF, NUL ...); Zl and Zp = the Unicode line and paragraph separators.
  const oneLine = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    // A value must not become a clickable link in a mail client. A scheme://, a www. name or a
    // javascript:, data: or cid: reference is replaced, so the only link is the one built from config.
    // A bare "example.com" can still be auto-linked by some clients; no rule can stop that without
    // damaging real names, so assertSafeEmail guards the parts we build instead.
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, '[link removed]')
    .replace(/\bwww\.\S+/gi, '[link removed]')
    // Only the marker is replaced for the next two (the words after it are harmless), and they match
    // everything assertSafeEmail rejects, so a caller's text can never make a render throw.
    .replace(/\b(?:javascript|vbscript|data|cid)\s*:/gi, '[link removed]')
    .replace(/\b(?:src|href|action|formaction)\s*=/gi, '[link removed]')
    .trim();
  return oneLine.length > MAX_VALUE_LENGTH ? `${oneLine.slice(0, MAX_VALUE_LENGTH - 1)}…` : oneLine;
}

type Parts = { subject: string; heading: string; lines: string[]; linkLabel: string };

/** The wording of each template, from already-cleaned values. Plain text; HTML is built from the same parts. */
function parts(template: EmailTemplate, v: Record<string, string>): Parts {
  const doc = `${v.documentType} ${v.documentNumber}`;
  switch (template) {
    case 'approval.pending':
      return {
        subject: `Approval needed: ${doc}`,
        heading: 'An approval is waiting for you',
        lines: [`${v.requesterName} asked you to review ${doc}.`],
        linkLabel: 'Open the request',
      };
    case 'approval.reminder':
      return {
        subject: `Reminder: approval needed for ${doc}`,
        heading: 'A reminder: still waiting for you',
        lines: [`${doc} from ${v.requesterName} is still waiting for your decision.`],
        linkLabel: 'Open the request',
      };
    case 'approval.escalated':
      return {
        subject: `Escalated: approval needed for ${doc}`,
        heading: 'An approval was escalated to you',
        lines: [
          `${doc} from ${v.requesterName} was waiting on ${v.escalatedFromName} and has now come to you.`,
        ],
        linkLabel: 'Open the request',
      };
    case 'approval.decided':
      return {
        subject: `${doc}: ${v.decision}`,
        heading: 'Your request has a decision',
        lines: [`${v.deciderName} marked ${doc} as ${v.decision}.`],
        linkLabel: 'See the decision',
      };
    case 'approval.blocked':
      return {
        subject: `Action needed: ${doc} is blocked`,
        heading: 'A request could not move forward',
        lines: [`${doc} is blocked: ${v.reason}.`],
        linkLabel: 'Open the request',
      };
    case 'document.infected':
      return {
        subject: 'A file was rejected by the virus scan',
        heading: 'A file was rejected',
        lines: [`The upload ${v.filename} failed the virus scan and was not saved.`],
        linkLabel: 'Open the workspace',
      };
    case 'outbox.dead_letter':
      return {
        subject: 'An email could not be delivered',
        heading: 'An email could not be delivered',
        lines: [
          `A ${v.failedTemplate} email failed after ${v.attempts} attempts and was given up on.`,
        ],
        linkLabel: 'Open the workspace',
      };
    case 'quotation.accepted':
      return {
        subject: `Accepted: quotation ${v.quotationNumber}`,
        heading: 'A quotation was accepted',
        lines: [`${v.customerName} accepted quotation ${v.quotationNumber}.`],
        linkLabel: 'Open the quotation',
      };
    case 'crm.assigned':
      return {
        subject: `Assigned to you: ${v.entityType} ${v.entityName}`,
        heading: 'Something was assigned to you',
        lines: [`${v.assignerName} assigned the ${v.entityType} ${v.entityName} to you.`],
        linkLabel: 'Open it in the workspace',
      };
    case 'crm.follow_up_digest':
      return {
        subject: 'Your follow-ups for today',
        heading: 'Your follow-ups for today',
        lines: [`Due today: ${v.dueCount}. Overdue: ${v.overdueCount}.`],
        linkLabel: 'Open your follow-ups',
      };
    case 'quotation.sent':
      return {
        subject: `Quotation ${v.quotationNumber} is ready for you`,
        heading: 'A quotation is ready for you',
        lines: [
          `Hello ${v.customerName}, quotation ${v.quotationNumber} is ready to review. It is valid until ${formatCustomerDate(v.validUntil ?? '')}.`,
          'Nothing is attached to this email: open the portal to see the quotation.',
        ],
        linkLabel: 'View the quotation',
      };
    case 'quotation.expiring':
      return {
        subject: `Quotation ${v.quotationNumber} expires soon`,
        heading: 'A quotation is about to expire',
        lines: [
          `Quotation ${v.quotationNumber} for ${v.customerName} is valid until ${formatCustomerDate(v.validUntil ?? '')}.`,
        ],
        linkLabel: 'View the quotation',
      };
    case 'quotation.expired':
      return {
        subject: `Quotation ${v.quotationNumber} has expired`,
        heading: 'A quotation has expired',
        lines: [
          `Quotation ${v.quotationNumber} for ${v.customerName} was valid until ${formatCustomerDate(v.validUntil ?? '')} and can no longer be accepted.`,
        ],
        linkLabel: 'View the quotation',
      };
    case 'portal.invite':
      return {
        subject: 'You are invited to the customer portal',
        heading: 'You are invited to the customer portal',
        lines: [
          `An account was created for ${v.customerName}. You will receive a separate message to activate it.`,
          'If you did not expect this invitation, you can ignore this email.',
        ],
        linkLabel: 'Go to the portal sign-in',
      };
    case 'people.record.incomplete':
      return {
        subject: `Employee record incomplete: ${v.employeeName}`,
        heading: 'An employee record is incomplete',
        lines: [`The record of ${v.employeeName} is missing details HR needs.`],
        linkLabel: 'Open the record',
      };
    case 'people.document.expiring':
      return {
        subject: `Document expiring: ${v.employeeName}`,
        heading: 'An employee document is about to expire',
        lines: [`A document on the record of ${v.employeeName} expires soon.`],
        linkLabel: 'Open the documents',
      };
    case 'people.calendar.republished':
      return {
        subject: 'Holiday list changed: check approved leave',
        heading: 'The holiday list was changed',
        lines: [
          `${v.actorName} changed a published holiday list. Some approved leave may now count a different number of days.`,
        ],
        linkLabel: 'Review the leave',
      };
    case 'people.leave.cancel_requested':
      return {
        subject: `Leave cancellation requested: ${v.documentNumber}`,
        heading: 'Someone asked to cancel leave',
        lines: [
          `${v.actorName} asked to cancel leave ${v.documentNumber}, which has already started.`,
        ],
        linkLabel: 'Open the request',
      };
    case 'people.advance.settlement_due':
      return {
        subject: `Advance to settle: ${v.documentNumber}`,
        heading: 'An advance is due for settlement',
        lines: [
          `Advance ${v.documentNumber} is due for settlement. Submit your claim or return the balance.`,
        ],
        linkLabel: 'Open the advance',
      };
    case 'people.advance.overdue':
      return {
        subject: `Advance overdue: ${v.documentNumber}`,
        heading: 'An advance is overdue',
        lines: [`Advance ${v.documentNumber} of ${v.employeeName} is past its settlement date.`],
        linkLabel: 'Open the advance',
      };
    case 'people.checkin.photo_missing':
      return {
        subject: 'Your check-in photo did not arrive',
        heading: 'A check-in has no photo',
        lines: [
          'Your last check-in was saved without its photo. Open your attendance to see what to do.',
        ],
        linkLabel: 'Open your attendance',
      };
    case 'people.register.locked':
      return {
        subject: `Payroll inputs locked: ${v.documentNumber}`,
        heading: 'Payroll inputs were locked',
        lines: [`${v.actorName} locked the payroll inputs for ${v.documentNumber}.`],
        linkLabel: 'Open the payroll inputs',
      };
    case 'people.review.phase_opened':
      return {
        subject: 'A review step is open for you',
        heading: 'A performance review needs you',
        lines: [`${v.actorName} opened a review step that needs your part.`],
        linkLabel: 'Open your reviews',
      };
    case 'people.review.reminder':
      return {
        subject: 'Reminder: your review part is due',
        heading: 'Your review part is still due',
        lines: ['A part of a performance review is still waiting for you.'],
        linkLabel: 'Open your reviews',
      };
    case 'people.review.released':
      return {
        subject: 'Your review is ready to read',
        heading: 'Your performance review was released',
        lines: [`${v.actorName} released your performance review.`],
        linkLabel: 'Open your review',
      };
    case 'payroll.payslip_ready':
      return {
        subject: 'Your payslip is ready',
        heading: 'Your payslip is ready',
        lines: [`Your payslip for ${v.periodName} is ready.`],
        linkLabel: 'Open your payslips',
      };
    case 'users.invite_approval_needed':
      return {
        subject: `Approval needed: invite ${v.personName}`,
        heading: 'An invitation needs your approval',
        lines: [
          `${v.requesterName} asked to invite ${v.personName} with permissions beyond their own.`,
        ],
        linkLabel: 'Review the request',
      };
    case 'users.invite_approval_decided':
      return {
        subject: `Invitation ${v.decision}: ${v.personName}`,
        heading: 'Your invitation request has a decision',
        lines: [`${v.deciderName} marked the invitation for ${v.personName} as ${v.decision}.`],
        linkLabel: 'Open the invitation requests',
      };
    case 'procurement.rfq_invited':
      return {
        subject: `Request for quotation ${v.rfqNumber} from ${v.buyerName}`,
        heading: 'You are invited to quote',
        lines: [
          `${v.buyerName} invites you to quote on request for quotation ${v.rfqNumber}. Quotes are due by ${formatCustomerDate(v.deadline ?? '')}.`,
          'Nothing is attached to this email: sign in to the portal to see the request and its files.',
        ],
        linkLabel: 'View the request',
      };
    case 'procurement.po_issued':
      return {
        subject: `Purchase order ${v.poNumber} from ${v.buyerName}`,
        heading: 'You have a new purchase order',
        lines: [
          `${v.buyerName} issued purchase order ${v.poNumber} to you.`,
          'Nothing is attached to this email: sign in to the portal to see the order and acknowledge it.',
        ],
        linkLabel: 'View the purchase order',
      };
    case 'procurement.po_amended':
      return {
        subject: `Purchase order ${v.poNumber} was changed`,
        heading: 'A purchase order was changed',
        lines: [
          `${v.buyerName} changed purchase order ${v.poNumber} (version ${v.versionNo}).`,
          'Sign in to the portal to see what changed and acknowledge the new version.',
        ],
        linkLabel: 'View the purchase order',
      };
    case 'procurement.po_ack_reminder':
      return {
        subject: `Please acknowledge purchase order ${v.poNumber}`,
        heading: 'A purchase order is waiting for your answer',
        lines: [
          `${v.buyerName} issued purchase order ${v.poNumber} on ${formatCustomerDate(v.issuedOn ?? '')} and is waiting for your answer.`,
          'Sign in to the portal to acknowledge it or say you cannot fulfil it.',
        ],
        linkLabel: 'Answer in the portal',
      };
    case 'inventory.reorder':
      return {
        subject: `${v.itemCode} is at or below its minimum stock`,
        heading: 'An item needs reordering',
        lines: [
          `${v.itemCode} ${v.itemName} has ${v.available} available in ${v.warehouseName}. Its minimum is ${v.minQuantity}.`,
        ],
        linkLabel: 'Open the reorder list',
      };
    case 'contract.signing_requested':
      return {
        subject: `Contract ${v.contractNumber} is ready for your signature`,
        heading: 'A contract is waiting for your signature',
        lines: [
          `${v.companyName} sent you contract ${v.contractNumber} to sign. The request is open until ${formatCustomerDate(v.expiresOn ?? '')}.`,
          'Nothing is attached to this email: open the portal to read and sign the contract.',
        ],
        linkLabel: 'Open the contract',
      };
    case 'contract.signing_reminder':
      return {
        subject: `Reminder: contract ${v.contractNumber} is waiting for your signature`,
        heading: 'A contract is still waiting for your signature',
        lines: [
          `${v.companyName} is waiting for your signature on contract ${v.contractNumber}. The request closes on ${formatCustomerDate(v.expiresOn ?? '')}.`,
        ],
        linkLabel: 'Open the contract',
      };
    case 'contract.signing_code':
      return {
        subject: `Your signing code for contract ${v.contractNumber}`,
        heading: 'Your signing code',
        lines: [
          `Your code to sign contract ${v.contractNumber} is ${v.code}. It works for ${v.validMinutes} minutes.`,
          'If you did not ask for a code, you can ignore this email.',
        ],
        linkLabel: 'Open the contract',
      };
    case 'contract.completed':
      return {
        subject: `Contract ${v.contractNumber} is signed by everyone`,
        heading: 'A contract is fully signed',
        lines: [`${v.customerName} and the company have signed contract ${v.contractNumber}.`],
        linkLabel: 'Open the contract',
      };
    case 'contract.declined':
      return {
        subject: `Contract ${v.contractNumber} was declined`,
        heading: 'A contract was declined',
        lines: [`${v.customerName} declined contract ${v.contractNumber}: ${v.reason}.`],
        linkLabel: 'Open the contract',
      };
    case 'invoice.reminder':
      return {
        subject: `Payment reminder for ${v.customerName}`,
        heading: 'Invoices are waiting for payment',
        lines: [
          `Hello ${v.customerName}, these invoices are due: ${v.invoiceNumbers}.`,
          `Number of invoices: ${v.invoiceCount}. Amount due: ${v.totalDue}. The oldest was due on ${formatCustomerDate(v.oldestDueDate ?? '')}.`,
          'If you have already paid, send the payment proof in the portal.',
        ],
        linkLabel: 'View your invoices',
      };
    case 'payment.rejected':
      return {
        subject: `Payment ${v.paymentReference} was not accepted`,
        heading: 'A payment could not be accepted',
        lines: [
          `Your payment ${v.paymentReference} of ${v.amount} was not accepted: ${v.reason}.`,
          'Open the portal to see what to do next.',
        ],
        linkLabel: 'View the payment',
      };
    case 'payment.received':
      return {
        subject: `Payment ${v.paymentReference} received`,
        heading: 'We received your payment',
        lines: [`Your payment ${v.paymentReference} of ${v.amount} was received and confirmed.`],
        linkLabel: 'View the payment',
      };
  }
}

/**
 * The company logo to show at the top of an email: the tenant whose public logo address it names. The address holds
 * no document id, so an email sent long ago shows whatever logo the company has now.
 */
export interface EmailLogo {
  tenantId: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The absolute public address of the logo: the app's own URL plus `/brand/logo/<tenantId>`, the
 * same-origin route that serves the API's public logo. Built from config and one guid, never from caller text.
 */
export function buildLogoUrl(baseUrl: string, logo: EmailLogo): string {
  if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) {
    throw new EmailTemplateError('the logo base must be an http(s) URL');
  }
  if (!GUID.test(logo.tenantId)) {
    throw new EmailTemplateError('the logo tenant id must be a guid');
  }
  return `${baseUrl.replace(/\/+$/, '')}/brand/logo/${logo.tenantId.toLowerCase()}`;
}

/** The one link, drawn as a button in the colour of the workspace's primary button (and ZITADEL's emails). */
const BUTTON_STYLE =
  'display: inline-block; background-color: #2563eb; color: #ffffff; font-weight: 600; text-decoration: none; padding: 10px 20px; border-radius: 6px;';

/** Printed under the button with the full address, for a mail client that breaks the button. */
const LINK_FALLBACK = "If the button doesn't work, copy this link:";

const LOGO_IMG_STYLE =
  'display: block; height: 40px; max-width: 200px; width: auto; border: 0; margin: 0 0 16px;';

/** The one image tag an email may hold. The alt text is the (cleaned, escaped) company name, shown when images are off. */
function logoImg(url: string, alt: string): string {
  return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" height="40" style="${LOGO_IMG_STYLE}">`;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Matches the logo tag `logoImg` builds for `url` and nothing looser: the attributes src, alt, height and style, in
 * that order, with exactly this src, height and style. The alt is whatever escaped text the company name gave (it
 * holds no quote or angle bracket once escaped). Any other attribute, address or tag shape does not match.
 */
function logoImgPattern(url: string): RegExp {
  return new RegExp(
    `^<img src="${escapeRegExp(escapeHtml(url))}" alt="[^"<>]*" height="40" style="${escapeRegExp(LOGO_IMG_STYLE)}">$`,
  );
}

/** Every image tag in `html`, however it is written: a tag whose name is `img` in any case, with optional spaces. */
const IMG_TAG = /<\s*img\b[^>]*>/gi;

const RENDERED_KEYS = 'html,subject,text';
const HTML_FORBIDDEN =
  /<\s*(?:img|image|iframe|object|embed|link|form|script|video|audio|source)\b|\b(?:src|srcset|background)\s*=|\burl\s*\(/i;
const REFERENCE_FORBIDDEN = /\bcid:|\bdata:[a-z]+\/|\b(?:javascript|vbscript):/i;
/** A link with a scheme, anywhere in a part (text, html attribute or plain). */
const SCHEME_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
/** A protocol-relative link in an html attribute: href="//host/path". */
const RELATIVE_URL_ATTR = /\b(?:href|action|formaction)\s*=\s*["']?(\/\/[^\s"'<>]+)/gi;

/**
 * The last line of defence, run on every rendered email: it throws unless the email is exactly
 * { subject, text, html }, has no image, file or script reference, and every link points at one of
 * `allowedHosts` (host with port, as `URL.host` gives it). The renderer cannot produce such an email
 * today; this keeps it that way when someone edits a template. `allowedLogoUrl` is the address of the
 * company logo the renderer built (R6Q20): an email may hold one image tag, exactly the one `logoImg` writes for that
 * address (exact attribute set, exact address), and it is taken out before the image check. Any other image, a
 * second copy, or that tag with another attribute or address still throws.
 */
export function assertSafeEmail(
  email: RenderedEmail,
  allowedHosts: readonly string[],
  allowedLogoUrl?: string,
): void {
  if (Object.keys(email).sort().join() !== RENDERED_KEYS) {
    throw new EmailTemplateError('an email is only subject, text and html: no attachments');
  }
  if (/[\r\n]/.test(email.subject)) {
    throw new EmailTemplateError('the email subject must be one line');
  }
  let html = email.html;
  if (allowedLogoUrl !== undefined) {
    const tags = html.match(IMG_TAG) ?? [];
    const [only] = tags;
    if (tags.length === 1 && only !== undefined && logoImgPattern(allowedLogoUrl).test(only)) {
      html = html.replace(only, '');
    }
  }
  if (HTML_FORBIDDEN.test(html)) {
    throw new EmailTemplateError('the email html must not embed images, files or scripts');
  }
  for (const part of [email.subject, email.text, email.html]) {
    if (REFERENCE_FORBIDDEN.test(part)) {
      throw new EmailTemplateError('the email must not reference attachments or scripts');
    }
    const found = [
      ...(part.match(SCHEME_URL) ?? []),
      ...[...part.matchAll(RELATIVE_URL_ATTR)].map((m) => `https:${m[1] ?? ''}`),
    ];
    for (const url of found) {
      let host: string;
      try {
        host = new URL(url).host;
      } catch {
        throw new EmailTemplateError('the email contains a link that is not a valid URL');
      }
      if (!allowedHosts.includes(host)) {
        throw new EmailTemplateError('the email contains a link to a host that is not ours');
      }
    }
  }
}

/**
 * Renders one email. `opts.workspaceUrl` is WORKSPACE_PUBLIC_URL; `opts.portalUrl` is PORTAL_PUBLIC_URL
 * and is needed only by the customer-facing templates (they throw without it). Throws EmailTemplateError
 * for a forbidden variable key, a link path outside the template's own areas, or a result that
 * assertSafeEmail refuses. `opts.logo` and `opts.companyName` (R6Q20) put the company logo, on the same host as the
 * email's link, above the heading; without a logo the email is as before.
 */
export function renderEmail(
  template: EmailTemplate,
  vars: EmailVars,
  opts: {
    workspaceUrl: string;
    portalUrl?: string | undefined;
    logo?: EmailLogo | null | undefined;
    companyName?: string | null | undefined;
  },
): RenderedEmail {
  if (!(EMAIL_TEMPLATES as readonly string[]).includes(template)) {
    throw new EmailTemplateError(`unknown email template: ${String(template)}`);
  }
  // Checked over every key the caller passed, including ones this template would ignore.
  for (const key of Object.keys(vars)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new EmailTemplateError(`email variable "${key}" is not allowed in an email`);
    }
  }

  const values: Record<string, string> = {};
  for (const key of EMAIL_TEMPLATE_VARS[template]) {
    const given = vars[key];
    const cleaned = typeof given === 'string' ? clean(given) : '';
    values[key] = cleaned === '' ? (NEUTRAL_DEFAULTS[key] ?? '') : cleaned;
  }

  // A bad linkPath throws here instead of being repaired: a wrong link is a bug in the caller.
  const rule = TEMPLATE_LINKS[template];
  const given = values.linkPath;
  const path = given === undefined || given === '' ? rule.fallback : given;
  const baseUrl = rule.base === 'portal' ? opts.portalUrl : opts.workspaceUrl;
  if (baseUrl === undefined) {
    // Deny by default: a customer email is never sent with a link borrowed from another host.
    throw new EmailTemplateError(`the ${template} email needs PORTAL_PUBLIC_URL`);
  }
  const link =
    rule.base === 'portal'
      ? buildPortalLink(baseUrl, path, rule.areas)
      : buildLink(baseUrl, path, rule.areas);
  const p = parts(template, values);
  const note =
    rule.base === 'portal'
      ? 'You need to sign in to the customer portal to see the details.'
      : 'You need to sign in to Business OS to see the details.';

  const text = [p.heading, '', ...p.lines, '', `${p.linkLabel}: ${link}`, '', note].join('\n');
  const logoUrl = opts.logo ? buildLogoUrl(baseUrl, opts.logo) : null;
  const logoTag = logoUrl === null ? null : logoImg(logoUrl, clean(opts.companyName ?? ''));
  const html = [
    '<!doctype html>',
    '<html><body style="font-family: sans-serif; line-height: 1.5; color: #1a1a1a;">',
    ...(logoTag === null ? [] : [logoTag]),
    `<h2 style="font-size: 18px;">${escapeHtml(p.heading)}</h2>`,
    ...p.lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p><a href="${escapeHtml(link)}" style="${BUTTON_STYLE}">${escapeHtml(p.linkLabel)}</a></p>`,
    `<p style="color: #444; font-size: 14px;">${escapeHtml(`${LINK_FALLBACK} ${link}`)}</p>`,
    `<p style="color: #666; font-size: 13px;">${escapeHtml(note)}</p>`,
    '</body></html>',
  ].join('\n');

  const rendered = { subject: p.subject, text, html };
  assertSafeEmail(rendered, [new URL(baseUrl).host], logoUrl ?? undefined);
  return rendered;
}
