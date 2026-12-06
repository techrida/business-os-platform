// The line comparison stays internal (unit S05, AC-4): no key of the vendor portal's RFQ views names a comparison
// figure, a score or the recommendation. Pure: reads the zod schemas only.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/sourcing/comparison/comparison.portal-keys.test.ts
import { VendorPortalRfqListItemSchema, VendorPortalRfqViewSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

/** Every key path of a schema: objects by key, arrays as `[]`, nullable and optional unwrapped. */
function keyPaths(schema: z.ZodType, prefix = ''): string[] {
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) {
    return keyPaths(schema.unwrap() as z.ZodType, prefix);
  }
  if (schema instanceof z.ZodArray) return keyPaths(schema.element as z.ZodType, `${prefix}[].`);
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape as Record<string, z.ZodType>).flatMap(([k, v]) => [
      `${prefix}${k}`,
      ...keyPaths(v, `${prefix}${k}.`),
    ]);
  }
  return [];
}

const COMPARISON_KEYS = [
  'cells',
  'lineTotalNpr',
  'diffFromEstimateNpr',
  'diffFromEstimatePct',
  'diffFromLowestNpr',
  'diffFromLowestPct',
  'isLowest',
  'estimatedAmountNpr',
  'estimatedUnitPrice',
  'score',
  'isRecommended',
  'totalNpr',
];

describe('vendor portal RFQ views', () => {
  it('the vendor portal RFQ views carry no comparison key', () => {
    for (const schema of [VendorPortalRfqViewSchema, VendorPortalRfqListItemSchema]) {
      const paths = keyPaths(schema);
      expect(paths.length).toBeGreaterThan(0);
      const leaked = paths.filter((p) => COMPARISON_KEYS.includes(p.split('.').at(-1) ?? ''));
      expect(leaked).toEqual([]);
    }
  });
});
