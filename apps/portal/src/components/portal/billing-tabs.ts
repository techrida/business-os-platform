// The Billing tab bar of the customer portal. Commercial's C26 adds `Statement` here.
import type { PortalTab } from './portal-tabs';
export const BILLING_TABS: readonly PortalTab[] = [
  { label: 'Invoices', href: '/invoices', owns: ['/invoices'] },
  { label: 'Payments', href: '/payments', owns: ['/payments'] },
];
