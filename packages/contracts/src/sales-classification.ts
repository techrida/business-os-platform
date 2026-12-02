import { z } from 'zod';

export const SUPPLY_TYPES = ['goods', 'service', 'mixed'] as const;
export const SUPPLY_KINDS = ['goods', 'service'] as const;
export const SupplyTypeSchema = z.enum(SUPPLY_TYPES);
export const SupplyKindSchema = z.enum(SUPPLY_KINDS);
export type SupplyType = z.infer<typeof SupplyTypeSchema>;
export type SupplyKind = z.infer<typeof SupplyKindSchema>;
export const UnitCodeSchema = z.string().trim().min(1).max(20);
export const HsCodeInputSchema = z
  .string()
  .transform((code) => code.replace(/[. ]/g, ''))
  .pipe(z.string().regex(/^\d{4,10}$/));
export function formatHsCode(digits: string): string {
  return [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8), digits.slice(8)]
    .filter(Boolean)
    .join('.');
}
export const HsCodePolicySchema = z.strictObject({ mode: z.enum(['off', 'optional', 'required']) });
export const LineClassificationIssueSchema = z.object({
  lineNo: z.number().int().positive(),
  code: z.enum(['hs_code_required', 'hs_code_not_allowed', 'line_kind_mismatch']),
});
export type LineClassificationIssue = z.infer<typeof LineClassificationIssueSchema>;

export const LineClassificationInput = {
  kind: SupplyKindSchema.optional(),
  hsCode: HsCodeInputSchema.optional(),
};
export const LineClassificationDto = {
  kind: SupplyKindSchema.nullish().transform((value) => value ?? null),
  hsCode: z.string().nullish().transform((value) => value ?? null),
  hsDescription: z.string().nullish().transform((value) => value ?? null),
};
