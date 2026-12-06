// Moved from `projects/timesheets.ts` so client files can read them without the zod schemas; that file re-exports them.
import type { TimesheetStatus } from '../projects/timesheets.js';

/** A submitted entry is locked until it is returned or rejected (US-210). */
export function timesheetEntryEditable(status: TimesheetStatus): boolean {
  return status === 'draft' || status === 'returned';
}
