import type { AddressLines, CountryCode } from '@bos/contracts';

import { addressText } from './display';

/** A customer's address as one line: street, city and country name, or "Not set" (optional address). */
export function CustomerAddress({
  address,
  country,
  className,
}: {
  address: AddressLines | null;
  country: CountryCode;
  className?: string | undefined;
}) {
  if (address === null) return <span className={className}>Not set</span>;
  return <span className={className}>{addressText(address, country)}</span>;
}
