import type { GoLiveItemState, PeopleGoLiveItem } from '@bos/contracts';

export const GO_LIVE_ITEM_KEYS = [
  'retention.checkin_photo',
  'retention.checkin_location',
  'retention.raw_punches',
  'retention.leave_evidence',
  'retention.employee_file',
  'retention.performance_reviews',
  'calendar.weekend_rule',
  'calendar.holidays_published',
  'leave.year_basis',
  'leave.year_open',
  'leave.types_active',
  'leave.private_types',
  'leave.rules_confirmed',
  'attendance.shift',
  'attendance.checkin_policy',
  'attendance.consent_text',
  'expense.categories',
  'expense.bands',
  'expense.advance_settlement_days',
  'performance.template',
  'documents.types',
] as const;

export type GoLiveItemKey = (typeof GO_LIVE_ITEM_KEYS)[number];

export interface GoLiveItemDefinition {
  key: GoLiveItemKey;
  label: string;
  otherwise: Exclude<GoLiveItemState, 'ok'>;
  blocksGoLive: boolean;
  href: string;
}

export const GO_LIVE_ITEMS: readonly GoLiveItemDefinition[] = [
  {
    key: 'retention.checkin_photo',
    label: 'Retention: check-in photos',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'retention.checkin_location',
    label: 'Retention: check-in locations',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'retention.raw_punches',
    label: 'Retention: device punches',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'retention.leave_evidence',
    label: 'Retention: leave evidence',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'retention.employee_file',
    label: 'Retention: employee files',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'retention.performance_reviews',
    label: 'Retention: performance reviews',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/retention',
  },
  {
    key: 'calendar.weekend_rule',
    label: 'Weekend days',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/calendar',
  },
  {
    key: 'calendar.holidays_published',
    label: 'Public holidays of this year',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/calendar',
  },
  {
    key: 'leave.year_basis',
    label: 'Leave year basis',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/leave-types',
  },
  {
    key: 'leave.year_open',
    label: 'Leave year',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/leave-types',
  },
  {
    key: 'leave.types_active',
    label: 'Leave types in use',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/leave-types',
  },
  {
    key: 'leave.private_types',
    label: 'Private leave types',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/leave-types',
  },
  {
    key: 'leave.rules_confirmed',
    label: 'Leave rules',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/leave-types',
  },
  {
    key: 'attendance.shift',
    label: 'Work shifts',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/shifts',
  },
  {
    key: 'attendance.checkin_policy',
    label: 'Check-in rules',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/attendance',
  },
  {
    key: 'attendance.consent_text',
    label: 'Check-in consent text',
    otherwise: 'empty',
    blocksGoLive: false,
    href: '/settings/people/attendance',
  },
  {
    key: 'expense.categories',
    label: 'Expense categories',
    otherwise: 'empty',
    blocksGoLive: true,
    href: '/settings/people/expenses',
  },
  {
    key: 'expense.bands',
    label: 'Expense approval bands',
    otherwise: 'not_confirmed',
    blocksGoLive: true,
    href: '/settings/people/expenses',
  },
  {
    key: 'expense.advance_settlement_days',
    label: 'Advance settlement period',
    otherwise: 'empty',
    blocksGoLive: false,
    href: '/settings/people/expenses',
  },
  {
    key: 'performance.template',
    label: 'Review template',
    otherwise: 'empty',
    blocksGoLive: false,
    href: '/settings/people/performance-templates',
  },
  {
    key: 'documents.types',
    label: 'Employee document types',
    otherwise: 'not_confirmed',
    blocksGoLive: false,
    href: '/people',
  },
];

export function goLiveItems(passed: ReadonlyMap<GoLiveItemKey, boolean>): PeopleGoLiveItem[] {
  return GO_LIVE_ITEMS.map((item) => ({
    key: item.key,
    label: item.label,
    state: passed.get(item.key) === true ? 'ok' : item.otherwise,
    blocksGoLive: item.blocksGoLive,
    href: item.href,
  }));
}

export function goLiveReady(items: readonly PeopleGoLiveItem[]): boolean {
  return items.every((item) => !item.blocksGoLive || item.state === 'ok');
}
