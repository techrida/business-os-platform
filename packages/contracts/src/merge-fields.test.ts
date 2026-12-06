// The merge-field catalogue and its two text functions (unit C11): unknown keys are found once each, tokens are
// replaced without escaping (the renderer escapes), and no field reaches cost, margin or rates.
// Run with: pnpm --filter @bos/contracts exec vitest run src/merge-fields.test.ts
import { describe, expect, it } from 'vitest';

import {
  MERGE_FIELD_LABELS,
  MERGE_FIELDS,
  mergeFieldList,
  renderMerge,
  unknownMergeFields,
} from './merge-fields.js';

describe('merge fields', () => {
  it('lists unknown fields once each, in order', () => {
    expect(
      unknownMergeFields(
        'Dear {{customer.legal_name}}, {{foo.bar}} {{ foo.bar }} {{}}',
        'quotation',
      ),
    ).toEqual(['foo.bar', '']);
    expect(unknownMergeFields('{{contract.number}}', 'quotation')).toEqual(['contract.number']);
    expect(unknownMergeFields('{{contract.number}}', 'contract')).toEqual([]);
  });

  it('replaces known fields and empties unknown ones', () => {
    expect(renderMerge('Hi {{ contact.name }}, {{x}}!', { 'contact.name': 'Sita' })).toBe(
      'Hi Sita, !',
    );
    expect(renderMerge('No tokens here.', { 'contact.name': 'Sita' })).toBe('No tokens here.');
    expect(renderMerge('Open {{ only', {})).toBe('Open {{ only');
  });

  it('has no field for cost, margin or rates, and a label for every field', () => {
    for (const key of [...MERGE_FIELDS.quotation, ...MERGE_FIELDS.contract]) {
      expect(key).not.toMatch(/cost|margin|rate|internal/);
      expect(MERGE_FIELD_LABELS[key]).toBeDefined();
    }
    expect(MERGE_FIELDS.quotation).toHaveLength(27);
    expect(mergeFieldList('quotation').fields).toHaveLength(MERGE_FIELDS.quotation.length);
    expect(mergeFieldList('quotation').fields[0]).toEqual({
      key: 'customer.legal_name',
      label: 'Customer legal name',
      sample: 'Himal Traders Pvt. Ltd.',
    });
  });
});
