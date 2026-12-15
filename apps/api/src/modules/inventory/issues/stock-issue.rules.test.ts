import { describe, expect, it } from 'vitest';

import {
  issueCan,
  issueConfirmedEvent,
  issueReversedEvent,
  ISSUE_COMPONENT_KEY,
  overReturn,
} from './stock-issue.rules';

describe('stock issue rules', () => {
  it('offers draft actions only to a caller who may move stock', () => {
    expect(issueCan({ status: 'draft', isReversal: false, undone: false, mayMove: true })).toEqual({
      edit: true,
      post: true,
      discard: true,
      reverse: false,
    });
    expect(
      issueCan({ status: 'posted', isReversal: false, undone: false, mayMove: true }).reverse,
    ).toBe(true);
    expect(
      issueCan({ status: 'posted', isReversal: true, undone: false, mayMove: true }).reverse,
    ).toBe(false);
    expect(
      issueCan({ status: 'posted', isReversal: false, undone: true, mayMove: true }).reverse,
    ).toBe(false);
    expect(
      issueCan({ status: 'draft', isReversal: false, undone: false, mayMove: false }).edit,
    ).toBe(false);
  });

  it('groups costs by category, emits the purpose component, and omits a zero-cost event', () => {
    expect(ISSUE_COMPONENT_KEY).toEqual({
      project: 'issue_project',
      internal_use: 'issue_internal',
      fixed_asset: 'issue_fixed_asset',
    });
    expect(
      issueConfirmedEvent({
        issueId: 'issue',
        number: 'ISS-1',
        occurredOn: '2026-12-15',
        purpose: 'project',
        projectId: 'project',
        costCenterId: 'cc',
        departmentId: 'dept',
        costs: [
          { categoryId: 'b', costNpr: '5.00' },
          { categoryId: 'a', costNpr: '2.25' },
          { categoryId: 'b', costNpr: '3.00' },
        ],
      }),
    ).toMatchObject({
      eventType: 'supply.stock_issue.confirmed',
      sourceType: 'stock_issue',
      components: [
        { key: 'issue_project', amount: '2.25', amountNpr: '2.25', link: { ownerId: 'a' } },
        { key: 'issue_project', amount: '8.00', amountNpr: '8.00', link: { ownerId: 'b' } },
      ],
    });
    expect(
      issueConfirmedEvent({
        issueId: 'issue',
        number: 'ISS-2',
        occurredOn: '2026-12-15',
        purpose: 'internal_use',
        projectId: null,
        costCenterId: null,
        departmentId: 'dept',
        costs: [{ categoryId: 'a', costNpr: '0.00' }],
      }),
    ).toBeNull();
  });

  it('marks the original event when a reversal event is created', () => {
    expect(
      issueReversedEvent({
        reversalId: 'reversal',
        number: 'ISS-2',
        occurredOn: '2026-12-15',
        originalId: 'original',
      }),
    ).toMatchObject({
      eventType: 'supply.stock_issue.reversed',
      sourceId: 'reversal',
      reverses: {
        sourceType: 'stock_issue',
        sourceId: 'original',
        eventType: 'supply.stock_issue.confirmed',
      },
    });
  });

  it('uses the shared over-return error contract', () => {
    expect(overReturn().getResponse()).toEqual({
      code: 'over_return',
      message: 'The quantity to undo is more than was issued.',
    });
  });
});
