// Customer statement of account (P7 C26, names/commercial/api.md 3.9): the period a staff user or a customer asks for,
// and whether the customer portal offers the statement (switch outbound.customer_statement, off by default).
import { z } from 'zod';

/** The longest period one statement covers, in days, both ends counted. */
export const STATEMENT_MAX_DAYS = 366;

/** Days from `from` to `to`, both counted (`2026-01-01` to `2026-01-01` is 1). Both are YYYY-MM-DD. */
export function statementSpanDays(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
}

export const StatementQuerySchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date() })
  .refine((q) => q.from <= q.to && statementSpanDays(q.from, q.to) <= STATEMENT_MAX_DAYS, {
    message: 'From must be on or before To, and the period at most one year.',
    path: ['to'],
  });
export type StatementQuery = z.infer<typeof StatementQuerySchema>;

/** The period both screens start with: the 90 days that end on `today` (YYYY-MM-DD). */
export function defaultStatementPeriod(today: string): StatementQuery {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 89 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { from, to: today };
}

/** `[P] GET /v1/portal/statement`: whether the caller's company offers the statement in the portal. */
export const PortalStatementStatusSchema = z.strictObject({ enabled: z.boolean() });
export type PortalStatementStatus = z.infer<typeof PortalStatementStatusSchema>;
