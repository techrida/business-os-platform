import type { CloseCheck } from '../periods/close-check.registry';
import { GlManualJournalsService } from './gl-manual-journals.service';

export function pendingManualJournalsCheck(journals: GlManualJournalsService): CloseCheck {
  return {
    key: 'pending_manual_journals',
    async run(tx, scope, period) {
      const blockers = await journals.pendingInPeriod(tx, scope, period.startDate, period.endDate);
      return {
        ok: blockers === 0,
        blockers,
        detail:
          blockers === 0
            ? 'No manual journal is waiting for approval'
            : `${blockers} manual journal${blockers === 1 ? ' is' : 's are'} waiting for approval`,
        link: '/accounting/manual-journals?status=pending_approval',
      };
    },
  };
}
