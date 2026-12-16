import type { ReactNode } from 'react';

import { listPerformanceReviews } from '@/lib/api-performance';

import type { EmployeeTabPanelProps } from '../employee-tab-panels';
import { ReviewList } from './review-list';

export async function EmployeePerformanceTab(props: EmployeeTabPanelProps): Promise<ReactNode> {
  const { items } = await listPerformanceReviews(props.session, {
    employeeId: props.employeeId,
    limit: 50,
  });
  return (
    <ReviewList items={items} caption="Performance reviews" emptyTitle="No reviews yet" />
  );
}
