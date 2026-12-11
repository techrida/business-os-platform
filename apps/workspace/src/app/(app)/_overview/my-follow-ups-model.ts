import type { ActivityDto } from '@bos/contracts';
export const FOLLOW_UP_READS = ['customer.read', 'crm.lead.read', 'crm.opportunity.read', 'quotation.read'] as const;
export interface FollowUpCounts { overdue: number; dueToday: number; next7: number }
export function addDays(_day: string, _n: number): string { throw new Error('not implemented'); }
export function followUpCounts(_items: readonly ActivityDto[], _me: string, _now: Date): FollowUpCounts { throw new Error('not implemented'); }
