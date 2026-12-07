import type { ContractCapabilities, ContractDto, ContractVersionDto } from '@bos/contracts';

export const CONTRACT_ID = '11111111-1111-4111-8111-111111111111';
export const VERSION_ID = '22222222-2222-4222-8222-222222222222';

export const NO_CAPABILITIES: ContractCapabilities = {
  edit: false,
  submit: false,
  discard: false,
  revise: false,
  send: false,
  countersign: false,
  voidRequest: false,
  remind: false,
  recordSignedCopy: false,
  terminate: false,
};

export function versionOf(over: Partial<ContractVersionDto> = {}): ContractVersionDto {
  return {
    id: VERSION_ID,
    versionNo: 2,
    status: 'draft',
    quotationVersionId: null,
    templateId: '33333333-3333-4333-8333-333333333333',
    templateName: 'Standard NDA',
    clauses: [
      { key: 'c1', title: 'Confidentiality', body: 'Each party keeps it secret.' },
      { key: 'c2', title: 'Term', body: 'Five years.' },
    ],
    clausesEdited: false,
    changeReason: null,
    currency: null,
    amount: null,
    amountNpr: null,
    renderState: 'none',
    renderedSha256: null,
    approvalRequestId: null,
    submittedAt: null,
    approvedAt: null,
    signedAt: null,
    signedVia: null,
    signedCopyDocumentId: null,
    createdByName: 'Sam Sales',
    version: 4,
    ...over,
  };
}

export function contractOf(
  over: Partial<ContractDto> = {},
  can: Partial<ContractCapabilities> = {},
): ContractDto {
  const currentVersion = versionOf();
  return {
    id: CONTRACT_ID,
    number: 'CON-0001',
    title: 'Acme NDA',
    contractType: 'nda',
    status: 'draft',
    customer: { id: '44444444-4444-4444-8444-444444444444', name: 'Acme Pvt Ltd' },
    contact: null,
    quotation: null,
    salesOrder: null,
    project: null,
    effectiveFrom: null,
    effectiveTo: null,
    terminatedAt: null,
    terminateReason: null,
    ownerName: 'Sam Sales',
    currentVersion,
    versions: [
      {
        id: currentVersion.id,
        versionNo: 2,
        status: 'draft',
        createdAt: '2026-12-02T10:00:00.000Z',
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        versionNo: 1,
        status: 'superseded',
        createdAt: '2026-12-01T10:00:00.000Z',
      },
    ],
    signatureRequest: null,
    can: { ...NO_CAPABILITIES, ...can },
    version: 3,
    ...over,
  };
}
