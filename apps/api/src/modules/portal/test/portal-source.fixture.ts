import type { PortalVersionHead, PortalViewSource } from '../portal.store';

export const PORTAL_FIXTURE_DOC = '0a000000-0000-4000-8000-000000000005';
/** The entity address setting (`entity.address`): the lines, city and country together. */
export const PORTAL_FIXTURE_ADDRESS = {
  line: '1 Durbar Marg',
  city: 'Kathmandu',
  country: 'NP',
} as const;

export interface PortalSourceSeed {
  versionId: string;
  quotationId?: string;
  number: string;
  revisionNo?: number;
  status: PortalVersionHead['status'];
  rejectionSource?: 'customer' | 'internal' | null;
  partyId?: string;
  rendered?: boolean;
  /** The version's stored document_style; absent means never rendered (null). */
  documentStyle?: unknown;
  /** On an accepted seed: staff have confirmed the portal acceptance's evidence (F1-Q28). */
  evidenceConfirmed?: boolean;
  /** When it was sent; absent means sent for a status only a sent version reaches, never sent otherwise. */
  sentAt?: Date | null;
  /** The quotation's newest version is cancelled (a Lost deal). */
  quotationCancelled?: boolean;
}

/** A whole internal source; internal columns ride along so a leak shows up in the output. */
export function portalSourceOf(s: PortalSourceSeed): PortalViewSource {
  return {
    version: {
      id: s.versionId,
      billingMode: 'schedule',
      revisionNo: s.revisionNo ?? 1,
      status: s.status,
      rejectionSource: s.rejectionSource ?? null,
      currency: 'USD',
      issueDate: '2026-11-08',
      validUntil: '2026-11-23',
      scope: 'Supply and install 12 panels',
      assumptions: null,
      exclusions: null,
      termsAndConditions: null,
      deliveryTimeline: '6 weeks',
      paymentSchedule: [{ label: 'Advance', percent: '60' }],
      subtotal: '540000.00',
      discountAmount: '0.00',
      taxableAmount: '540000.00',
      taxAmount: '70200.00',
      total: '610200.00',
      renderState: s.rendered === true ? 'rendered' : 'none',
      renderedDocumentId: s.rendered === true ? PORTAL_FIXTURE_DOC : null,
      renderedSha256: s.rendered === true ? Buffer.alloc(32, 7) : null,
      fxRate: '133.500000',
      amountNpr: '81463700.00',
      internalCostTotal: '400000.00',
      marginPct: '25.9259',
    } as PortalViewSource['version'],
    quotation: { number: s.number },
    customer: {
      legalName: 'Himal Traders Pvt. Ltd.',
      panVatNo: 'ABC-12345',
      country: 'NP',
      addressLine: PORTAL_FIXTURE_ADDRESS.line,
      addressCity: PORTAL_FIXTURE_ADDRESS.city,
    },
    contact: { fullName: 'Sita Rai', emailNorm: 'sita@himal.example' },
    paymentTerm: { name: 'Net 30' },
    lines: [
      {
        lineNo: 1,
        description: 'Solar panel 550W',
        uom: 'pcs',
        quantity: '12.0000',
        unitPrice: '45000.00',
        gross: '540000.00',
        unitCost: '30000.00',
      } as PortalViewSource['lines'][number],
    ],
    taxSummary: [{ label: 'VAT', rate: '13.0000', base: '540000.00', tax: '70200.00' }],
    issuerLegalName: 'Techrida Pvt. Ltd.',
    documentStyle: s.documentStyle ?? null,
    renderAttempts: 0,
    quotationCancelled: s.quotationCancelled ?? false,
    sentAt:
      s.sentAt !== undefined
        ? s.sentAt
        : ['sent', 'accepted', 'expired'].includes(s.status) || s.rejectionSource === 'customer'
          ? new Date('2026-11-08T10:00:00Z')
          : null,
  };
}
