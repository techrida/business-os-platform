import type { VendorPortalCapability } from '@bos/contracts';

import type { PortalTab } from '@/components/portal/portal-tabs';

/** The Account tab bar of the vendor portal; Bank account only for a vendor who may change it. */
export function accountTabs(_capability: VendorPortalCapability): readonly PortalTab[] {
  throw new Error('not implemented');
}
