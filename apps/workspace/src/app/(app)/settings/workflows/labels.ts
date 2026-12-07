import { documentTypeLabel } from '@/app/(app)/inbox/inbox-params';
import { humanizeKey } from '@/lib/kernel-ui';

/** Role names as Settings > Access shows them (apps/api/src/modules/access-settings/access-catalogue.ts:34-130). */
export const ROLE_LABELS: Readonly<Record<string, string>> = {
  founder: 'Founder',
  management: 'Management',
  finance: 'Finance',
  accountant: 'Accountant',
  sales: 'Sales',
  marketing: 'Marketing',
  pmo: 'PMO',
  operations_head: 'Operations Head',
  procurement: 'Procurement',
  warehouse: 'Warehouse',
  operations_officer: 'Operations Officer',
  hr: 'HR',
  customer_user: 'Customer portal user',
  customer_admin: 'Customer portal admin',
  vendor_user: 'Vendor portal user',
};

/** The role's name; an unknown key in plain words. */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? humanizeKey(role);
}

/** The document type's name as the Inbox shows it; an unknown type in plain words. */
export function workflowTypeLabel(documentType: string): string {
  const known = documentTypeLabel(documentType);
  return known !== documentType ? known : humanizeKey(documentType);
}
