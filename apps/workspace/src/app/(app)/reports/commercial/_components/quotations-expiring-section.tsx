import {
  EXPIRY_WINDOWS,
  EXPIRY_WINDOW_LABELS,
  type ExpiryWindow,
  type ReportResult,
} from '@bos/contracts';
import { ReportSection } from './report-section';
export function QuotationsExpiringSection({
  within,
  hrefFor,
  ...props
}: {
  result: ReportResult | null;
  problem: string | null;
  exportHref: string | null;
  within: ExpiryWindow;
  hrefFor: (within: ExpiryWindow) => string;
}) {
  return (
    <ReportSection
      {...props}
      title="Quotations expiring"
      xLabel="Window"
      toggleLabel="Quotations expiring window"
      toggles={EXPIRY_WINDOWS.map((w) => ({
        label: EXPIRY_WINDOW_LABELS[w],
        href: hrefFor(w),
        current: within === w,
      }))}
    />
  );
}
