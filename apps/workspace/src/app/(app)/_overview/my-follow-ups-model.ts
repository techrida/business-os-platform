// The caller's own planned follow-ups by due day (unit C05): the numbers behind the Overview card.
import type { ActivityDto } from '@bos/contracts';

import { isOverdue } from '@/components/p2/crm/forms';
import { kathmanduToday } from '@/components/p2/quotations/expiry';

/** The reads that let a person see an activity (its subject's read, as in ActivitiesService.list). */
export const FOLLOW_UP_READS = [
  'customer.read',
  'crm.lead.read',
  'crm.opportunity.read',
  'quotation.read',
] as const;

export interface FollowUpCounts {
  overdue: number;
  dueToday: number;
  next7: number;
}

/** '2026-12-05' plus 3 -> '2026-12-08' (calendar days, UTC arithmetic on the date string). */
export function addDays(day: string, n: number): string {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000);
  return next.toISOString().slice(0, 10);
}

export function followUpCounts(
  items: readonly ActivityDto[],
  me: string,
  now: Date,
): FollowUpCounts {
  const today = kathmanduToday(now);
  const end = addDays(today, 7);
  let overdue = 0;
  let dueToday = 0;
  let next7 = 0;
  for (const item of items) {
    if (!item.planned || item.assigneeUserId !== me || !item.dueAt) continue;
    if (isOverdue(item, now)) {
      overdue += 1;
      continue;
    }
    const day = kathmanduToday(new Date(item.dueAt));
    if (day === today) dueToday += 1;
    else if (day > today && day <= end) next7 += 1;
  }
  return { overdue, dueToday, next7 };
}
