// The Billing tab bar of the customer portal. Commercial's C26 adds `Statement`, shown only while the company offers
// the statement (the switch outbound.customer_statement); the pages read that status and pass it in.
import type { PortalTab } from './portal-tabs';

export function billingTabs({ statement }: { statement: boolean }): readonly PortalTab[] {
  return [
    { label: 'Invoices', href: '/invoices', owns: ['/invoices'] },
    { label: 'Payments', href: '/payments', owns: ['/payments'] },
    ...(statement ? [{ label: 'Statement', href: '/statement', owns: ['/statement'] }] : []),
  ];
}
