// Migration 0866 writes the default quotation template as two JSON literals; they must equal the contract constants
// the render job uses for an entity without a row (builtInQuotationTemplate), or a migrated entity would print
// differently from a new one. @bos/db cannot import @bos/contracts, so this test lives in the API.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/document-templates/default-template-sql.test.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

const MIGRATION = join(
  __dirname,
  '../../../../../packages/db/migrations/0866_document_templates_default_rows.sql',
);

describe('0866 default template', () => {
  it('the migrated blocks and signature equal the built-in template', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const literals = [...sql.matchAll(/'(\[.*\]|\{.*\})'::jsonb/g)].map(
      (m) => JSON.parse(m[1]!) as unknown,
    );
    expect(literals).toHaveLength(2);
    expect(literals[0]).toEqual(DEFAULT_QUOTATION_TEMPLATE_BLOCKS);
    expect(literals[1]).toEqual(DEFAULT_TEMPLATE_SIGNATURE_BLOCK);
  });
});
