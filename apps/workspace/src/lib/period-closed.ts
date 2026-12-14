import { ErrorBodySchema, PeriodClosedErrorSchema } from '@bos/contracts';

/** Words a closed accounting period refusal so the person can correct the document date. */
export function periodClosedMessage(err: unknown): string | null {
  if (
    typeof err !== 'object' ||
    err === null ||
    !('status' in err) ||
    err.status !== 409 ||
    !('body' in err)
  )
    return null;
  const body = ErrorBodySchema.safeParse(err.body);
  if (!body.success) return null;
  const closed = PeriodClosedErrorSchema.safeParse(body.data.error);
  return closed.success
    ? `${closed.data.details.periodName} is closed. Use a date in an open period.`
    : null;
}
