import Link from 'next/link';

import { Alert } from '@/components/portal/alert';

/** Why the payment form is not offered: KYB verification must be approved before invoice payments. */
export function KybPaymentNotice({ isAdmin }: { isAdmin: boolean }) {
  return (
    <Alert tone="warning" role="status">
      Complete KYB verification before submitting invoice payments.{' '}
      {isAdmin ? (
        <Link href="/kyb">Go to KYB verification</Link>
      ) : (
        'Contact your company admin to complete KYB verification.'
      )}
    </Alert>
  );
}
