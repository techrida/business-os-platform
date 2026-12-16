import type { PortalContractDto, SignerDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ContractView } from './contract-view';

const contractId = '11111111-1111-4111-8111-111111111111';

function sampleContract(over: Partial<PortalContractDto> = {}): PortalContractDto {
  return {
    id: contractId,
    number: 'CON-2083-0004',
    title: 'Support agreement',
    contractType: 'nda',
    state: 'awaiting_signature',
    sentAt: '2026-12-01T00:00:00.000Z',
    signedAt: null,
    effectiveTo: null,
    documentSha256: null,
    expiresAt: null,
    signers: [],
    canSign: true,
    canDecline: false,
    consentText: 'I agree to sign this contract.',
    consentTextVersion: 'v1',
    signerName: null,
    signerTitle: null,
    companyName: 'Bookish Pvt Ltd',
    ...over,
  };
}

const signer = (over: Partial<SignerDto> & Pick<SignerDto, 'id' | 'seq'>): SignerDto => {
  const { id, seq, ...rest } = over;
  return {
    id,
    seq,
    party: 'customer',
    name: 'Parbati Rai',
    title: null,
    emailMasked: 'p***@example.com',
    status: 'signed',
    method: null,
    signedAt: '2026-12-01T00:00:00.000Z',
    declineReason: null,
    isCaller: false,
    ...rest,
  };
};

describe('ContractView', () => {
  it("offers signing only when it's the caller's turn", () => {
    const allowed = renderToStaticMarkup(
      <ContractView contract={sampleContract({ canSign: true })} />,
    );
    expect(allowed).toContain(`href="/contracts/${contractId}/sign"`);
    expect(allowed).toContain('Sign contract');
    expect(allowed).toContain(`href="/contracts/${contractId}/document"`);
    expect(allowed).toContain('Download PDF');
    expect(allowed).toContain('View PDF');

    const notAllowed = renderToStaticMarkup(
      <ContractView contract={sampleContract({ canSign: false })} />,
    );
    expect(notAllowed).not.toContain('Sign contract');
    expect(notAllowed).toContain(`href="/contracts/${contractId}/document"`);
    expect(notAllowed).toContain('Download PDF');
    expect(notAllowed).toContain('View PDF');
  });

  it('lists the signers in order', () => {
    const html = renderToStaticMarkup(
      <ContractView
        contract={sampleContract({
          signers: [
            signer({ id: '22222222-2222-4222-8222-222222222222', seq: 1 }),
            signer({
              id: '33333333-3333-4333-8333-333333333333',
              seq: 2,
              party: 'company',
              name: 'Mohan Shrestha',
              status: 'pending',
              signedAt: null,
            }),
          ],
        })}
      />,
    );

    expect(html).toMatch(/<h2[^>]*>Signers<\/h2>/);
    expect(html.indexOf('Parbati Rai')).toBeLessThan(html.indexOf('Mohan Shrestha'));
    expect(html).toContain('Your company');
    expect(html).toContain('Bookish Pvt Ltd');
    expect(html).toContain('Signed');
    expect(html).toContain('Waiting');
  });
});
