import type { ActivityDto } from '@bos/contracts';
import { isOverdue } from '@/components/p2/crm/forms';
import { kathmanduToday } from '@/components/p2/quotations/expiry';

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

/** Calendar arithmetic on a date string, independent of the server's time zone. */
export function addDays(day: string, n: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}
export function followUpCounts(
  items: readonly ActivityDto[],
  me: string,
  now: Date,
): FollowUpCounts {
  const today = kathmanduToday(now);
  const end = addDays(today, 7);
  const counts: FollowUpCounts = { overdue: 0, dueToday: 0, next7: 0 };
  for (const item of items) {
    if (!item.planned || item.assigneeUserId !== me || !item.dueAt) continue;
    if (isOverdue(item, now)) {
      counts.overdue++;
      continue;
    }
    const day = kathmanduToday(new Date(item.dueAt));
    if (day === today) counts.dueToday++;
    else if (day > today && day <= end) counts.next7++;
  }
  return counts;
}
