import type { LeavePolicyDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import {
  LEAVE_ACCRUAL_METHOD_LABELS,
  LEAVE_TYPE_STATUS_LABELS,
  LEAVE_TYPE_STATUS_TONES,
  NOT_CONFIRMED,
  daysText,
} from '@/components/people/labels/leave';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { getLeaveType } from '@/lib/api-leave';

import styles from '../../../_components/settings.module.css';
import admin from '../../../admin.module.css';
import { requireSection } from '../../../guard';
import {
  ActivateButton,
  AddRuleButton,
  ConfirmRuleButton,
  LeaveTypeForm,
  RetireButton,
} from '../leave-type-forms';

// One leave type (P7 unit H11): its details, Activate or Retire, and its dated rules. A new rule shows Not confirmed
// until HR confirms it (card A-22).

export const metadata: Metadata = { title: 'Leave type · Business OS' };

const days = (value: string | null): string => (value === null ? '—' : daysText(value));

function RulesTable({
  typeId,
  version,
  rules,
}: {
  typeId: string;
  version: number;
  rules: readonly LeavePolicyDto[];
}) {
  return (
    <Table caption="Rules" className={admin.local ?? ''}>
      <thead>
        <tr>
          <Th>From</Th>
          <Th>To</Th>
          <Th>Accrual</Th>
          <Th align="end">Days</Th>
          <Th align="end">Max balance</Th>
          <Th align="end">Carry-forward cap</Th>
          <Th>Confirmed</Th>
        </tr>
      </thead>
      <tbody>
        {rules.map((r) => (
          <tr key={r.id}>
            <Th scope="row">{r.effectiveFrom}</Th>
            <Td nowrap>{r.effectiveTo ?? 'Open'}</Td>
            <Td>{LEAVE_ACCRUAL_METHOD_LABELS[r.accrualMethod]}</Td>
            <Td align="end">{days(r.accrualDays)}</Td>
            <Td align="end">{days(r.maxBalanceDays)}</Td>
            <Td align="end">{days(r.carryForwardCapDays)}</Td>
            <Td>
              {r.confirmed ? (
                'Confirmed'
              ) : (
                <>
                  <Badge tone="warning">{NOT_CONFIRMED}</Badge>{' '}
                  <ConfirmRuleButton typeId={typeId} policyId={r.id} version={version} />
                </>
              )}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function LeaveTypePage(props: {
  params: Promise<{ id: string }>;
}): Promise<React.JSX.Element> {
  const session = await requireSection('people.leave-types');
  const { id } = await props.params;
  // The API's ParseUUIDPipe answers 400 to anything else; that is a page that does not exist.
  if (!z.guid().safeParse(id).success) notFound();
  const type = await getLeaveType(session, id).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  });

  return (
    <Page className={admin.page}>
      <Breadcrumb
        items={[
          { label: 'Settings', href: '/settings' },
          { label: 'Leave types', href: '/settings/people/leave-types' },
          { label: type.name },
        ]}
      />
      <PageHeader
        title={type.name}
        status={
          <Badge tone={LEAVE_TYPE_STATUS_TONES[type.status]}>
            {LEAVE_TYPE_STATUS_LABELS[type.status]}
          </Badge>
        }
        actions={
          type.status === 'active' ? (
            <RetireButton id={type.id} version={type.version} name={type.name} />
          ) : (
            <ActivateButton id={type.id} version={type.version} />
          )
        }
      />
      <div className={styles.column}>
        <Panel title="Details">
          <LeaveTypeForm type={type} />
        </Panel>
        <Panel
          title="Rules"
          actions={
            <AddRuleButton
              typeId={type.id}
              version={type.version}
              defaultFrom={kathmanduDateString(new Date())}
            />
          }
        >
          {type.policies.length > 0 ? (
            <RulesTable typeId={type.id} version={type.version} rules={type.policies} />
          ) : (
            <p>No rule yet. Add one with the days it earns, then activate the type.</p>
          )}
        </Panel>
      </div>
    </Page>
  );
}
