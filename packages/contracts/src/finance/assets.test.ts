import { describe, expect, it } from 'vitest';
import {
  AssignAssetBodySchema,
  CreateAssetClassBodySchema,
  CreateAssetBodySchema,
  assetClassMethodIssue,
} from './assets.js';
const id = '6c5c571a-6fb4-46ba-9c8b-a41650e9e122';
describe('fixed asset contracts', () => {
  it('requires a useful life for straight line classes', () => {
    expect(
      CreateAssetClassBodySchema.safeParse({
        name: 'Computers',
        method: 'straight_line',
        residualPct: '0',
      }).success,
    ).toBe(false);
    expect(assetClassMethodIssue({ method: 'straight_line', usefulLifeMonths: 60 })).toBeNull();
  });
  it('requires a positive diminishing rate', () => {
    expect(assetClassMethodIssue({ method: 'diminishing_balance', rateBp: 0 })).toMatch(
      /rate above zero/,
    );
    expect(
      CreateAssetClassBodySchema.safeParse({
        name: 'Vehicles',
        method: 'diminishing_balance',
        rateBp: 1200,
        residualPct: '0',
      }).success,
    ).toBe(true);
  });
  it('rejects unknown class fields and malformed residuals', () => {
    expect(
      CreateAssetClassBodySchema.safeParse({
        name: 'A',
        method: 'none',
        residualPct: '0',
        oops: true,
      }).success,
    ).toBe(false);
    expect(
      CreateAssetClassBodySchema.safeParse({ name: 'A', method: 'none', residualPct: '1.234' })
        .success,
    ).toBe(false);
  });
  it('validates a manually entered asset', () => {
    expect(
      CreateAssetBodySchema.safeParse({
        name: 'Laptop',
        assetClassId: id,
        acquiredOn: '2026-01-01',
        cost: '100.00',
      }).success,
    ).toBe(true);
    expect(
      CreateAssetBodySchema.safeParse({
        name: 'Laptop',
        assetClassId: id,
        acquiredOn: '2026-01-01',
        cost: '0',
      }).success,
    ).toBe(false);
  });
  it('requires the correct holder fields for each assignment kind', () => {
    expect(
      AssignAssetBodySchema.safeParse({
        expectedVersion: 1,
        holderKind: 'location',
        holderLabel: 'Office',
        fromDate: '2026-01-01',
      }).success,
    ).toBe(true);
    expect(
      AssignAssetBodySchema.safeParse({
        expectedVersion: 1,
        holderKind: 'employee',
        fromDate: '2026-01-01',
      }).success,
    ).toBe(false);
  });
});
