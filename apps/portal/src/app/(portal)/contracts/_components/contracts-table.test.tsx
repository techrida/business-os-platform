import type { PortalContractListItem } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ContractsTable } from './contracts-table';

const item = (
  over: Partial<PortalContractListItem> & Pick<PortalContractListItem, 'id' | 'state'>,
): PortalContractListItem => {
  const { id, state, ...rest } = over;
  return {
    id,
    number: 'CON-2083-0001',
    title: 'Support agreement',
    contractType: 'nda',
    state,
    sentAt: '2026-12-01T00:00:00.000Z',
    signedAt: null,
    effectiveTo: null,
    ...rest,
  };
};

describe('ContractsTable', () => {
  it('lists contracts with their status', () => {
    const html = renderToStaticMarkup(
      <ContractsTable
        items={[
          item({ id: '11111111-1111-4111-8111-111111111111', state: 'awaiting_signature' }),
          item({
            id: '22222222-2222-4222-8222-222222222222',
            number: 'CON-2083-0002',
            state: 'signed',
            signedAt: '2026-12-02T00:00:00.000Z',
          }),
        ]}
      />,
    );

    const headers = Array.from(
      html.matchAll(/<th scope="col">([^<]+)<\/th>/g),
      (match) => match[1],
    );
    expect(headers).toEqual(['Number', 'Title', 'Status', 'Sent', 'Signed']);
    expect(html).toContain('Waiting for signature');
    expect(html).toContain('Signed');
    expect(html).toContain('—');
  });

  it('each number links to its contract without staff-only fields', () => {
    const contract = item({
      id: '33333333-3333-4333-8333-333333333333',
      number: 'CON-2083-0003',
      state: 'signed',
    });
    const html = renderToStaticMarkup(<ContractsTable items={[contract]} />);

    expect(html).toContain(`href="/contracts/${contract.id}"`);
    expect(html).toContain(`>${contract.number}</a>`);
    for (const field of ['ownerUserId', 'margin', 'cost']) expect(html).not.toContain(field);
  });
});
