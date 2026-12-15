import { describe, expect, it } from 'vitest';

import {
  canTransitionStockIssue,
  CreateStockIssueBodySchema,
  ReverseStockIssueBodySchema,
  STOCK_ISSUE_TRANSITIONS,
  StockIssueViewSchema,
} from './issues.js';

describe('stock issue contracts', () => {
  it.each([
    ['draft', 'posted', true],
    ['draft', 'discarded', true],
    ['draft', 'draft', false],
    ['posted', 'draft', false],
    ['posted', 'discarded', false],
    ['posted', 'posted', false],
    ['discarded', 'draft', false],
    ['discarded', 'posted', false],
    ['discarded', 'discarded', false],
  ] as const)(
    'allows exactly the stock issue transitions of the table: %s -> %s',
    (from, to, allowed) => {
      expect(canTransitionStockIssue(from, to)).toBe(allowed);
    },
  );

  it('keeps the public transition map explicit', () => {
    expect(STOCK_ISSUE_TRANSITIONS).toEqual({
      draft: ['posted', 'discarded'],
      posted: [],
      discarded: [],
    });
    expect(canTransitionStockIssue('posted', 'discarded')).toBe(false);
  });

  it('parses issue bodies and rejects unknown view fields', () => {
    const line = {
      itemId: 'f6d6e4c0-dc4d-4d4f-9dc5-7c591613b641',
      locationId: '45a9084a-09e7-496d-ae1d-1d12466ba397',
      quantity: '1',
    };
    const common = {
      departmentId: '13b5571f-dca9-4edb-b311-97312e878979',
      warehouseId: '33e26e50-9bd8-4d14-aa54-280c2a5b9306',
      lines: [line],
    };
    const missingProject = CreateStockIssueBodySchema.safeParse({ ...common, purpose: 'project' });
    expect(missingProject.success).toBe(false);
    if (!missingProject.success)
      expect(missingProject.error.issues[0]?.path).toEqual(['projectId']);

    expect(
      CreateStockIssueBodySchema.safeParse({
        ...common,
        purpose: 'project',
        projectId: '49edcf80-cc1d-4ddc-bf01-fc7fd8595f8e',
      }).success,
    ).toBe(true);
    expect(
      CreateStockIssueBodySchema.safeParse({ ...common, purpose: 'internal_use' }).success,
    ).toBe(true);
    expect(
      CreateStockIssueBodySchema.safeParse({ ...common, purpose: 'internal_use', lines: [] })
        .success,
    ).toBe(false);
    expect(
      CreateStockIssueBodySchema.safeParse({
        ...common,
        purpose: 'internal_use',
        lines: [{ ...line, quantity: '0' }],
      }).success,
    ).toBe(false);
    expect(
      ReverseStockIssueBodySchema.safeParse({
        reason: '  ',
        occurredOn: '2026-12-15',
        lines: [{ issueLineId: 'f6d6e4c0-dc4d-4d4f-9dc5-7c591613b641', quantity: '1' }],
      }).success,
    ).toBe(false);

    expect(
      StockIssueViewSchema.safeParse({
        id: 'f6d6e4c0-dc4d-4d4f-9dc5-7c591613b641',
        number: null,
        purpose: 'internal_use',
        projectId: null,
        projectName: null,
        departmentName: 'Ops',
        warehouseCode: 'MAIN',
        status: 'draft',
        occurredOn: null,
        isReversal: false,
        costCenterId: null,
        departmentId: '13b5571f-dca9-4edb-b311-97312e878979',
        warehouseId: '33e26e50-9bd8-4d14-aa54-280c2a5b9306',
        reversesIssueId: null,
        reversesIssueNumber: null,
        reason: null,
        postedAt: null,
        version: 1,
        lines: [],
        can: { edit: true, post: true, discard: true, reverse: false },
        unknown: true,
      }).success,
    ).toBe(false);
  });
});
