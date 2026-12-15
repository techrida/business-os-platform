import type { SalesOrderDetail } from '@bos/contracts';

export function LinkedContractCard({
  contract,
}: {
  contract: NonNullable<SalesOrderDetail['contract']>;
}) {
  void contract;
  return null;
}
