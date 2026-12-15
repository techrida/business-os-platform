import { Alert } from '@/components/ui/alert';

export const BLOCKED_VENDOR_TEXT = 'This vendor is blocked. New requests and orders cannot use it.';

export function BlockedVendorBanner(): React.JSX.Element {
  return <Alert tone="warning" role="status" title={BLOCKED_VENDOR_TEXT} />;
}
