import type { ContractDto } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { CONTRACT_TYPE_LABELS } from '@/app/(app)/settings/documents/templates/_components/labels';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page';
import { FactList, type Fact } from '@/components/ui/panel';
import { money, when } from '@/lib/kernel-format';

import {
  CONTRACT_STATUS_LABELS,
  CONTRACT_STATUS_TONES,
  VERSION_STATUS_LABELS,
  VERSION_STATUS_TONES,
} from '../_lib/model';
import styles from './contracts.module.css';

const DASH = '—';

function effective(contract: ContractDto): string {
  if (contract.effectiveFrom === null) return DASH;
  const to = contract.effectiveTo === null ? DASH : when(contract.effectiveTo, 'date');
  return `${when(contract.effectiveFrom, 'date')} to ${to}`;
}

/** The title block of the contract page: number, title, both statuses, the actions and the facts under them. */
export function ContractHeader({
  contract,
  numberSystems,
  actions,
}: {
  contract: ContractDto;
  numberSystems: NumberSystems;
  actions: ReactNode;
}) {
  const version = contract.currentVersion;
  const facts: Fact[] = [
    { key: 'customer', label: 'Customer', value: contract.customer.name },
    { key: 'type', label: 'Type', value: CONTRACT_TYPE_LABELS[contract.contractType] },
    {
      key: 'value',
      label: 'Value',
      value:
        version.amount === null || version.currency === null
          ? DASH
          : money(version.amount, version.currency, numberSystems),
    },
    { key: 'effective', label: 'Effective', value: effective(contract) },
    { key: 'owner', label: 'Owner', value: contract.ownerName },
  ];
  if (contract.quotation !== null) {
    facts.push({
      key: 'quotation',
      label: 'Quotation',
      value: <Link href={`/quotations/${contract.quotation.id}`}>{contract.quotation.number}</Link>,
    });
  }
  facts.push({ key: 'version', label: 'Version', value: `Version ${version.versionNo}` });
  if (version.changeReason !== null) {
    facts.push({
      key: 'reason',
      label: 'Reason for this version',
      value: version.changeReason,
      wide: true,
    });
  }
  if (contract.status === 'terminated') {
    if (contract.terminatedAt !== null) {
      facts.push({
        key: 'terminated',
        label: 'Terminated',
        value: when(contract.terminatedAt, 'date'),
      });
    }
    facts.push({
      key: 'terminateReason',
      label: 'Reason',
      value: contract.terminateReason ?? DASH,
      wide: true,
    });
  }
  return (
    <div className={styles.header}>
      <PageHeader
        title={contract.title}
        description={contract.number}
        status={
          <span className={styles.badges}>
            <Badge tone={CONTRACT_STATUS_TONES[contract.status]}>
              {CONTRACT_STATUS_LABELS[contract.status]}
            </Badge>
            <Badge tone={VERSION_STATUS_TONES[version.status]}>
              {VERSION_STATUS_LABELS[version.status]}
            </Badge>
          </span>
        }
        actions={actions}
      />
      <FactList facts={facts} />
    </div>
  );
}
