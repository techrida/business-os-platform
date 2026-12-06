import type { PayoutStatus, RecordPayoutBody } from '@bos/contracts';

import type { BadgeTone } from '../../../procurement/orders/_lib/model';

export const PAYOUT_STATUS = {} as Record<PayoutStatus, { text: string; tone: BadgeTone }>;

export function readRecordPaymentForm(
  _form: FormData,
  _requestId: string,
): { ok: true; body: RecordPayoutBody } | { ok: false; errors: Record<string, string> } {
  throw new Error('not built yet');
}
