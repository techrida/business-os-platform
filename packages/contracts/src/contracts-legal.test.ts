// The contract request schemas (C14): which contract types need a quotation version or a customer, and the edit body
// that carries no money field (commercial values are copied from the quotation and never edited on the contract).
import { describe, expect, it } from 'vitest';

import { CreateContractBodySchema, UpdateContractVersionBodySchema } from './contracts-legal.js';

const QUOTATION_VERSION_ID = '0d9a6f3e-2c1b-4a5d-8e7f-112233445566';
const CUSTOMER_ID = '7b1c2d3e-4f5a-4b6c-9d8e-998877665544';

const issuePaths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (result.error?.issues ?? []).map((i) => i.path.join('.'));

describe('CreateContractBodySchema', () => {
  it('K1 a commercial type needs a quotation version and no customer', () => {
    const withCustomer = CreateContractBodySchema.safeParse({
      contractType: 'fixed_price',
      customerId: CUSTOMER_ID,
      title: 'Inventory rollout',
    });
    expect(withCustomer.success).toBe(false);
    expect(issuePaths(withCustomer)).toContain('quotationVersionId');

    const withVersion = CreateContractBodySchema.safeParse({
      contractType: 'fixed_price',
      quotationVersionId: QUOTATION_VERSION_ID,
      title: 'Inventory rollout',
    });
    expect(withVersion.success).toBe(true);
  });

  it('K2 an NDA needs a customer and no quotation version', () => {
    const withVersion = CreateContractBodySchema.safeParse({
      contractType: 'nda',
      customerId: CUSTOMER_ID,
      quotationVersionId: QUOTATION_VERSION_ID,
      title: 'Mutual NDA',
    });
    expect(withVersion.success).toBe(false);
    expect(issuePaths(withVersion)).toContain('customerId');

    const withCustomer = CreateContractBodySchema.safeParse({
      contractType: 'nda',
      customerId: CUSTOMER_ID,
      title: 'Mutual NDA',
    });
    expect(withCustomer.success).toBe(true);
  });
});

describe('UpdateContractVersionBodySchema', () => {
  it('K3 the edit body has no money field', () => {
    const clauses = [{ key: 'scope', title: 'Scope', body: 'Supply and install' }];
    expect(UpdateContractVersionBodySchema.safeParse({ clauses, expectedVersion: 1 }).success).toBe(
      true,
    );
    for (const extra of [
      { amount: '1' },
      { currency: 'USD' },
      { mergedValues: { 'contract.amount': '1' } },
    ]) {
      expect(
        UpdateContractVersionBodySchema.safeParse({ clauses, expectedVersion: 1, ...extra })
          .success,
      ).toBe(false);
    }
  });
});
