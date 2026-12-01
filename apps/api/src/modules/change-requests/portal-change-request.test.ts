import { randomUUID } from 'node:crypto';
import { PORTAL_CHANGE_REQUEST_KEYS, type ChangeRequestDto } from '@bos/contracts';
import { expect, it } from 'vitest';
import { portalChangeRequest } from './portal-change-request';

const request: ChangeRequestDto = {
  id: randomUUID(),
  projectId: randomUUID(),
  number: 'CR-1',
  origin: 'staff',
  title: 'Reduce scope',
  description: 'Remove a deliverable',
  reason: 'Customer request',
  status: 'assessing',
  requestedByUserId: randomUUID(),
  pricing: 'priced',
  currency: 'NPR',
  amount: '-100.00',
  nprEquivalent: '-100.00',
  requiresSignedAddendum: false,
  signedAddendumDocumentId: null,
  revisedQuotationId: randomUUID(),
  scopeImpact: 'Internal assessment',
  effortHours: '4',
  timelineImpactDays: -2,
  budgetImpact: 'Less labour',
  internalCostImpactNpr: '-50.00',
  marginImpactPct: '1.50',
  approvalRequestId: null,
  customerDecision: null,
  customerDecidedAt: null,
  documentIds: [],
  version: 2,
  createdAt: '2026-12-01T00:00:00.000Z',
};

it('returns only portal fields and preserves the signed customer price', () => {
  const result = portalChangeRequest(request);
  expect(Object.keys(result).sort()).toEqual([...PORTAL_CHANGE_REQUEST_KEYS].sort());
  expect(result).toMatchObject({ priced: true, amount: '-100.00', timelineImpactDays: -2 });
  for (const key of [
    'internalCostImpactNpr',
    'marginImpactPct',
    'effortHours',
    'revisedQuotationId',
  ]) {
    expect(result).not.toHaveProperty(key);
  }
});

it.each([
  ['submitted', 'submitted'],
  ['assessing', 'under_review'],
  ['pending_internal_approval', 'under_review'],
  ['pending_customer_approval', 'awaiting_your_approval'],
  ['approved', 'approved'],
  ['applied', 'approved'],
  ['rejected', 'rejected'],
  ['withdrawn', 'withdrawn'],
] as const)('maps %s to %s', (status, expected) => {
  expect(portalChangeRequest({ ...request, status }).status).toBe(expected);
});
