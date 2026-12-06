import { Alert } from './alert';

export interface NotReviewedBannerProps {
  /** True once an accountant signed the configuration off: the banner is not drawn. */
  reviewed: boolean;
}

/** Shown on statements, the VAT return, TDS registers and payroll reports until an accountant signs off. */
export function NotReviewedBanner({ reviewed }: NotReviewedBannerProps) {
  if (reviewed) return null;
  return <Alert tone="warning">Not reviewed by an accountant</Alert>;
}
