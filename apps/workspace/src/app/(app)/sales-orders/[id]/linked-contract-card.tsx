import type { SalesOrderDetail } from '@bos/contracts';

import detail from '@/components/p2/quotations/detail.module.css';
import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';

import { CONTRACT_STATUS_LABELS, CONTRACT_STATUS_TONES } from '../../contracts/_lib/model';

export function LinkedContractCard({
  contract,
}: {
  contract: NonNullable<SalesOrderDetail['contract']>;
}) {
  return (
    <Panel title="Contract" description="The contract made from this order's quotation.">
      <p className={detail.note}>
        <a href={`/contracts/${contract.id}`}>{contract.number}</a>{' '}
        <Badge tone={CONTRACT_STATUS_TONES[contract.status]}>
          {CONTRACT_STATUS_LABELS[contract.status]}
        </Badge>
      </p>
    </Panel>
  );
}
