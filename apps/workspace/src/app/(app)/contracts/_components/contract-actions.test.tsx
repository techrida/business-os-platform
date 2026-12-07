import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { contractOf } from './fixture';
import { ContractActions } from './contract-actions';

// The dialogs import the server actions, which import server-only modules.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));

const KEY = '99999999-9999-4999-8999-999999999999';

function html(can: Parameters<typeof contractOf>[1]): string {
  return renderToStaticMarkup(
    <ContractActions contract={contractOf({}, can)} idempotencyKey={KEY} />,
  );
}

describe('buttons follow the capabilities', () => {
  it('shows Submit and Discard draft for a draft the person may submit and discard', () => {
    const markup = html({ submit: true, discard: true });
    expect(markup).toContain('>Submit<');
    expect(markup).toContain('>Discard draft<');
    expect(markup).not.toContain('>Revise<');
    expect(markup).not.toContain('>Terminate<');
  });

  it('shows Revise and Terminate for an active contract and nothing of the draft buttons', () => {
    const markup = html({ revise: true, terminate: true });
    expect(markup).toContain('>Revise<');
    expect(markup).toContain('>Terminate<');
    expect(markup).not.toContain('>Submit<');
    expect(markup).not.toContain('>Discard draft<');
  });

  it('renders no button for the signature flags of the next unit', () => {
    const markup = html({
      send: true,
      countersign: true,
      voidRequest: true,
      remind: true,
      recordSignedCopy: true,
    });
    expect(markup).not.toContain('<button');
  });
});
