import type { RowMenuItem } from '@/components/ui/row-menu';

import { isPrEditable } from './requests/_lib/model';

export function purchaseRequestRowMenuItems(
  href: string,
  status: Parameters<typeof isPrEditable>[0],
  canCreate: boolean,
): RowMenuItem[] {
  return [
    { label: 'View', href },
    ...(canCreate && isPrEditable(status) ? [{ label: 'Edit', href: `${href}/edit` }] : []),
  ];
}

export function rfqRowMenuItems(href: string, status: string, canSourcing: boolean): RowMenuItem[] {
  return [
    { label: 'View', href },
    ...(canSourcing && status === 'open'
      ? [{ label: 'Record quotation', href: `${href}/quotations/new` }]
      : []),
  ];
}
