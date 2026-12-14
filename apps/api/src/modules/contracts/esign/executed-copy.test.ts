import { describe, expect, it } from 'vitest';

import type { ContractRenderView } from '../render/contract-html';
import { executedCopyGate, renderExecutedCopyHtml, type ExecutedCopyView } from './executed-copy';

const view = (name = 'Parbati Rai'): ExecutedCopyView => ({
  contract: {
    number: 'CON-2083/84-00001',
    title: 'Inventory system rollout',
    versionNo: 2,
    issuerLegalName: 'Techrida Pvt. Ltd.',
    customerLegalName: 'Himal Traders Pvt. Ltd.',
    clauses: [{ title: 'Scope', body: 'Supply and install.' }],
    signature: {
      companySignatoryLabel: 'For Techrida Pvt. Ltd.',
      customerAcceptanceLabel: 'For the customer',
      showDate: false,
    },
    sample: false,
  } satisfies ContractRenderView,
  signedDocumentSha256Hex: 'a'.repeat(64),
  requestId: 'request-1',
  completedAt: '2026-12-14T10:00:00.000Z',
  signers: [
    {
      seq: 1,
      party: 'customer',
      name,
      title: 'Director',
      method: 'typed',
      typedName: 'Parbati Rai',
      signedAt: '2026-12-14T09:00:00.000Z',
      ip: null,
      consentTextVersion: 'v1',
    },
    {
      seq: 2,
      party: 'company',
      name: 'Mohan Shrestha',
      title: null,
      method: 'drawn',
      typedName: null,
      signedAt: '2026-12-14T10:00:00.000Z',
      ip: '127.0.0.1',
      consentTextVersion: 'v1',
    },
  ],
});

describe('renderExecutedCopyHtml', () => {
  it('X3 lists every signer after the clauses', () => {
    const html = renderExecutedCopyHtml(view());
    expect(html.indexOf('Scope')).toBeLessThan(html.indexOf('Signature record'));
    expect(html).toContain('Parbati Rai');
    expect(html).toContain('Mohan Shrestha');
    expect(html).toContain('Typed: Parbati Rai');
    expect(html).toContain('Drawn');
    expect(html).toContain('a'.repeat(64));
    expect(html).toContain('request-1');
  });

  it('X4 escapes every signer value', () => {
    const html = renderExecutedCopyHtml(view('<script>x</script>'));
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
  });
});

describe('executedCopyGate', () => {
  it('X5 waits until every drawn signature is clean', () => {
    const state = (
      signerId: string,
      status:
        | 'awaiting_content'
        | 'quarantined'
        | 'clean'
        | 'infected'
        | 'rejected'
        | 'scan_failed'
        | null,
    ) => ({ signerId, status });
    expect(executedCopyGate([])).toEqual({ kind: 'ready' });
    expect(executedCopyGate([state('a', 'clean'), state('b', 'clean')])).toEqual({ kind: 'ready' });
    expect(executedCopyGate([state('a', 'clean'), state('b', 'quarantined')])).toEqual({
      kind: 'wait',
    });
    expect(executedCopyGate([state('a', 'scan_failed')])).toEqual({ kind: 'wait' });
    expect(executedCopyGate([state('a', 'quarantined'), state('b', 'infected')])).toEqual({
      kind: 'blocked',
      signerId: 'b',
      documentStatus: 'infected',
    });
    expect(executedCopyGate([state('a', 'rejected')])).toEqual({
      kind: 'blocked',
      signerId: 'a',
      documentStatus: 'rejected',
    });
    expect(executedCopyGate([state('a', null)])).toEqual({
      kind: 'blocked',
      signerId: 'a',
      documentStatus: 'missing',
    });
  });
});
