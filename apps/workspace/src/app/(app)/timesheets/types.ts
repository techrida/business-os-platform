import type { TimesheetEntryDto, TimesheetStatus, TimeUnit } from '@bos/contracts';

export const UNIT_LABELS: Record<TimeUnit, string> = {
  hours: 'Hours',
  half_day: 'Half day',
  full_day: 'Full day',
};
export const STATUS_LABELS: Record<TimesheetStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  line_manager_approved: 'Line manager approved',
  approved: 'Approved',
  returned: 'Returned',
  rejected: 'Rejected',
};
export type EntryRow = TimesheetEntryDto & {
  projectCode: string;
  workItemName: string | null;
  reason?: string | undefined;
};
export type ProjectOption = { id: string; label: string; description?: string };
export type ApprovalRow = {
  requestId: string;
  version: number;
  person: string;
  reason: string;
  submittedAt: string;
  entry: {
    projectCode: string;
    workItemId: string | null;
    workDate: string;
    unit: TimeUnit;
    quantity: string;
    hours: string;
    billable: boolean;
    description: string;
  } | null;
  error?: string;
};
export type ReadResult<T> = { ok: true; data: T } | { ok: false; message: string };
