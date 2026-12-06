// C28: the documents fields of the accept form. The form waits until every file is uploaded and scanned clean.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { UploadedFileItem } from '@/app/(portal)/projects/_components/direct-file-upload';

import {
  EvidenceUploadFields,
  evidenceBlocked,
  evidenceJson,
  scanStatusText,
  type EvidenceDraft,
} from './evidence-upload-fields';

const DOC = '69dd55b5-69c0-4eb6-a48c-04ac1d47f98c';
const QUOTATION = '0f8fad5b-d9cb-469f-a165-70867728950e';

const file = (status: string): UploadedFileItem => ({
  documentId: DOC,
  filename: 'po.pdf',
  status,
  scannedAt: status === 'clean' ? '2026-12-01T00:00:00Z' : null,
});
const draft = (over: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
  kind: 'purchase_order',
  files: [],
  reference: '',
  date: '',
  ...over,
});

describe('EvidenceUploadFields (C28)', () => {
  it('shows the group, one block per needed kind, and the three fields', () => {
    const html = renderToStaticMarkup(
      <EvidenceUploadFields
        quotationId={QUOTATION}
        kinds={['purchase_order', 'contract']}
        onBlockedChange={vi.fn()}
      />,
    );
    for (const text of [
      'Documents we need',
      'Purchase order',
      'Signed contract',
      'File',
      'Number',
      'Date',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('type="hidden" name="evidence" value="[]"');
  });

  it('writes only kinds with files into the evidence JSON', () => {
    expect(
      evidenceJson([
        draft({ files: [file('clean')], reference: ' PO-1 ' }),
        draft({ kind: 'contract' }),
      ]),
    ).toBe(`[{"kind":"purchase_order","documentIds":["${DOC}"],"reference":"PO-1"}]`);
  });

  it('blocks the form while a file uploads, is being checked or was rejected', () => {
    expect(evidenceBlocked([draft({ files: [file('quarantined')] })], false)).toBe(true);
    expect(evidenceBlocked([draft({ files: [file('infected')] })], false)).toBe(true);
    expect(evidenceBlocked([draft({ files: [file('clean')] })], false)).toBe(false);
    expect(evidenceBlocked([draft()], true)).toBe(true);
  });

  it('says Checking the file... while a scan runs', () => {
    expect(scanStatusText([draft({ files: [file('quarantined')] })])).toBe('Checking the file...');
    expect(scanStatusText([draft({ files: [file('clean')] })])).toBe('');
  });
});
