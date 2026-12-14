import {
  PEOPLE_EXPENSE_CLAIM_APPROVED,
  PostingEventV2Schema,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { claimPostingEvent, expenseFactsOf } from './expense-approval.rules.js';

const employeeId = '10000000-0000-4000-8000-000000000001';
const expenseAccountId = '10000000-0000-4000-8000-000000000002';
const projectId = '10000000-0000-4000-8000-000000000003';
const costCenterId = '10000000-0000-4000-8000-000000000004';
const advanceId = '10000000-0000-4000-8000-000000000005';

describe('expense approval rules', () => {
  it.each([
    ['100000.00', 'none'],
    ['100000.01', 'management'],
    ['1000000.00', 'management'],
    ['1000000.01', 'founder'],
    ['0.01', 'none'],
  ] as const)('R2 assigns a strict band to NPR %s', (totalNpr, band) => {
    expect(
      expenseFactsOf({
        totalNpr,
        overPolicy: false,
        lineManagerUserId: employeeId,
        bands: { managementNpr: '100000', founderNpr: '1000000' },
      }),
    ).toEqual({
      lineManagerUserId: employeeId,
      amountNpr: totalNpr,
      band,
      overPolicy: false,
    });
  });

  it('R2 keeps the over-policy flag independent of the amount band', () => {
    expect(
      expenseFactsOf({
        totalNpr: '10.00',
        overPolicy: true,
        lineManagerUserId: null,
        bands: { managementNpr: '100000', founderNpr: '1000000' },
      }),
    ).toEqual({ lineManagerUserId: null, amountNpr: '10.00', band: 'none', overPolicy: true });
  });

  it('R2 routes every claim to the Founder when the stored bands are inverted', () => {
    expect(
      expenseFactsOf({
        totalNpr: '0.01',
        overPolicy: false,
        lineManagerUserId: null,
        bands: { managementNpr: '200000', founderNpr: '100000' },
      }).band,
    ).toBe('founder');
  });

  it('R3 posts each reimbursable line to its expense account', () => {
    const claim = {
      id: '10000000-0000-4000-8000-000000000006',
      number: 'EXP-2026-0001',
      employeeId,
      projectId,
      costCenterId,
      advanceId: null,
      advanceAppliedNpr: '0.00',
    };
    const lines = [
      {
        amountNpr: '1500.00',
        reimbursable: true,
        expenseAccountId,
        projectId: null,
        costCenterId: null,
        description: 'Taxi',
      },
      {
        amountNpr: '200.00',
        reimbursable: false,
        expenseAccountId,
        projectId: null,
        costCenterId: null,
        description: 'Company paid meal',
      },
      {
        amountNpr: '300.00',
        reimbursable: true,
        expenseAccountId,
        projectId: '10000000-0000-4000-8000-000000000007',
        costCenterId: '10000000-0000-4000-8000-000000000008',
        description: null,
      },
    ];

    const event = claimPostingEvent(claim, lines, {
      accountingDate: '2026-12-07',
      documentDate: '2026-12-06',
    });
    expect(event).not.toBeNull();
    expect(PostingEventV2Schema.parse(event)).toEqual(event);
    expect(event).toMatchObject({
      eventType: PEOPLE_EXPENSE_CLAIM_APPROVED,
      sourceType: 'expense_claim',
      sourceId: claim.id,
      currency: 'NPR',
      fxRate: '1',
      party: { kind: 'employee', id: employeeId },
      components: [
        {
          key: 'expense',
          amount: '1500.00',
          amountNpr: '1500.00',
          link: { ownerType: 'expense_account', ownerId: expenseAccountId },
          dims: { employeeId, projectId, costCenterId },
          memo: 'Taxi',
        },
        {
          key: 'expense',
          amount: '300.00',
          amountNpr: '300.00',
          dims: {
            employeeId,
            projectId: '10000000-0000-4000-8000-000000000007',
            costCenterId: '10000000-0000-4000-8000-000000000008',
          },
        },
      ],
    });
    expect(
      claimPostingEvent(
        claim,
        lines.map((line) => ({ ...line, reimbursable: false })),
        { accountingDate: '2026-12-07', documentDate: '2026-12-06' },
      ),
    ).toBeNull();

    const withAdvance = claimPostingEvent(
      { ...claim, advanceId, advanceAppliedNpr: '100.00' },
      lines,
      { accountingDate: '2026-12-07', documentDate: '2026-12-06' },
    );
    expect(withAdvance?.components.at(-1)).toEqual({
      key: 'advance_applied',
      amount: '100.00',
      amountNpr: '100.00',
      link: { ownerType: 'travel_advance', ownerId: advanceId },
      dims: { employeeId },
    });
  });
});
