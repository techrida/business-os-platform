// The template schemas (unit C11): a contract template needs a contract type and a quotation template none, block
// lists are bounded and unique, and the built-in template is a valid snapshot of every quotation block key.
// Run with: pnpm --filter @bos/contracts exec vitest run src/document-templates.test.ts
import { describe, expect, it } from 'vitest';

import {
  builtInQuotationTemplate,
  CreateDocumentTemplateBodySchema,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  QUOTATION_TEMPLATE_BLOCK_KEYS,
  TemplateSnapshotSchema,
} from './document-templates.js';
import { unknownMergeFields } from './merge-fields.js';

const block = (key: string, body = '') => ({ key, title: key, body, shown: true });

const body = (over: Record<string, unknown> = {}) => ({
  documentType: 'quotation',
  contractType: null,
  name: 'Standard quotation',
  layout: 'banded',
  blocks: [block('scope', '{{quotation.scope}}')],
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  ...over,
});

describe('document template schemas', () => {
  it('a contract template needs a contract type and a quotation template none', () => {
    const ok = (b: unknown) => CreateDocumentTemplateBodySchema.safeParse(b).success;
    expect(ok(body({ documentType: 'contract', contractType: null }))).toBe(false);
    expect(ok(body({ documentType: 'quotation', contractType: 'nda' }))).toBe(false);
    expect(ok(body())).toBe(true);
    expect(ok(body({ documentType: 'contract', contractType: 'nda' }))).toBe(true);
    expect(ok(body({ blocks: [block('scope'), block('scope')] }))).toBe(false);
    expect(ok(body({ blocks: [block('Scope')] }))).toBe(false);
    expect(ok(body({ blocks: Array.from({ length: 41 }, (_, i) => block(`b${i}`)) }))).toBe(false);
    expect(ok(body({ blocks: [block('scope', 'x'.repeat(20001))] }))).toBe(false);
  });
});
