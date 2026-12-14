import { describe, expect, it } from 'vitest';

import {
  CountersignBodySchema,
  CreateSignatureRequestBodySchema,
  SignContractBodySchema,
} from './contract-signing.js';

const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMPANY_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const HASH = 'a'.repeat(64);

const signer = (party: 'customer' | 'company', userId: string) => ({ party, userId });
const request = (signers: ReturnType<typeof signer>[]) => ({ signers, expectedVersion: 1 });
const consent = {
  method: 'typed' as const,
  typedName: 'Parbati Rai',
  consent: true as const,
  consentTextVersion: '2026-12' as const,
  documentSha256: HASH,
};

describe('contract signing schemas', () => {
  it('a request needs a customer, a company and no repeat', () => {
    expect(
      CreateSignatureRequestBodySchema.safeParse(request([signer('customer', CUSTOMER_ID)]))
        .success,
    ).toBe(false);
    expect(
      CreateSignatureRequestBodySchema.safeParse(request([signer('company', COMPANY_ID)])).success,
    ).toBe(false);
    const duplicate = request([
      signer('customer', CUSTOMER_ID),
      signer('company', CUSTOMER_ID.toUpperCase()),
    ]);
    expect(CreateSignatureRequestBodySchema.safeParse(duplicate).error?.issues[0]?.message).toBe(
      'A person can sign only once.',
    );
    const tooMany = request([
      signer('customer', CUSTOMER_ID),
      signer('company', COMPANY_ID),
      ...Array.from({ length: 5 }, (_, index) =>
        signer('company', `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, '0')}`),
      ),
    ]);
    expect(CreateSignatureRequestBodySchema.safeParse(tooMany).success).toBe(false);
    expect(
      CreateSignatureRequestBodySchema.parse(
        request([signer('customer', CUSTOMER_ID), signer('company', COMPANY_ID)]),
      ).signers[0]?.title,
    ).toBeNull();
  });

  it('a signature names its method', () => {
    expect(CountersignBodySchema.safeParse({ ...consent, typedName: undefined }).success).toBe(
      false,
    );
    expect(
      CountersignBodySchema.safeParse({
        ...consent,
        method: 'drawn',
        typedName: undefined,
      }).success,
    ).toBe(false);
    expect(CountersignBodySchema.safeParse({ ...consent, consent: false }).success).toBe(false);
    expect(
      CountersignBodySchema.safeParse({ ...consent, consentTextVersion: '2025-01' }).success,
    ).toBe(false);
    expect(
      CountersignBodySchema.safeParse({ ...consent, documentSha256: HASH.toUpperCase() }).success,
    ).toBe(false);
    expect(CountersignBodySchema.safeParse(consent).success).toBe(true);
  });

  it('the portal code is six digits', () => {
    for (const code of ['12345', '1234567', '12a456']) {
      expect(SignContractBodySchema.safeParse({ ...consent, code }).success).toBe(false);
    }
    expect(SignContractBodySchema.safeParse({ ...consent, code: '004213' }).success).toBe(true);
  });
});
