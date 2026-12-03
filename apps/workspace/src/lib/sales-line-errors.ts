import { LineClassificationIssueSchema } from '@bos/contracts';
import { z } from 'zod';
const fields = {
  hs_code_required: ['hsCode', 'Choose an HS code.'],
  hs_code_not_allowed: ['hsCode', 'Remove the HS code from this line.'],
  line_kind_mismatch: ['kind', 'Choose a type that matches this document.'],
} as const;
export function salesLineErrors(error: unknown): Record<string, string> {
  const record = z.record(z.string(), z.unknown());
  const parsed = z.object({ status: z.literal(422), body: record }).safeParse(error);
  if (!parsed.success) return {};
  const body = parsed.data.body;
  const envelope = record.safeParse(body.error);
  const data = envelope.success ? envelope.data : body;
  if (data.code === 'supply_type_mismatch')
    return { supplyType: 'Use the supply type of the original document.' };
  if (data.code === 'supply_type_required') return { supplyType: 'Choose a supply type.' };
  if (data.code !== 'line_classification') return {};
  const details = record.safeParse(data.details);
  const issues = LineClassificationIssueSchema.array().safeParse(
    data.issues ?? (details.success ? details.data.issues : undefined),
  );
  return issues.success
    ? Object.fromEntries(
        issues.data.map((issue) => {
          const [field, message] = fields[issue.code];
          return [`lines.${issue.lineNo - 1}.${field}`, message];
        }),
      )
    : {};
}
