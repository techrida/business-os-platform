import type { VendorPortalCapability } from '@bos/contracts';

import type { PortalTab } from '@/components/portal/portal-tabs';

/** The Account tab bar of the vendor portal; Bank account only for a vendor who may change it. */
export function accountTabs(capability: VendorPortalCapability): readonly PortalTab[] {
  const papers: PortalTab = {
    label: 'Company papers',
    href: '/vendor/onboarding/upload',
    owns: ['/vendor/account', '/vendor/onboarding'],
  };
  if (capability !== 'full') return [papers];
  return [
    papers,
    { label: 'Bank account', href: '/vendor/bank-account', owns: ['/vendor/bank-account'] },
  ];
}
