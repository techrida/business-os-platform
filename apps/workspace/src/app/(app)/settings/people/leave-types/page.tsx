import { LeaveYearBasisSchema, type LeaveTypeDto, type LeaveYearDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { Metadata } from 'next';
import Link from 'next/link';

import {
  DEFAULT_PLEASE_CONFIRM,
  LEAVE_ACCRUAL_METHOD_LABELS,
  LEAVE_TYPE_STATUS_LABELS,
  LEAVE_TYPE_STATUS_TONES,
  NOT_CONFIRMED,
  daysText,
} from '@/components/people/labels/leave';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getSetting } from '@/lib/api-admin';
import { listLeaveTypes, listLeaveYears } from '@/lib/api-leave';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { yearBounds } from './bounds';
import { AddLeaveTypeButton, BasisForm, CloseYearButton, OpenYearButton } from './leave-type-forms';

// Settings > People > Leave types (P7 unit H11): the leave types with their rule in force, the leave year basis and
// the leave years. Shipped types, unconfirmed rules and an unsaved basis say so until HR confirms them (card A-22).

export const metadata: Metadata = { title: 'Leave types · Business OS' };

function RuleInForce({ type }: { type: LeaveTypeDto }) {
  const rule = type.policyInForce;
  if (rule === null) return <>None</>;
  return (
    <>
      {LEAVE_ACCRUAL_METHOD_LABELS[rule.accrualMethod]}
      {rule.accrualDays === null ? null : ` · ${daysText(rule.accrualDays)}`}
      {rule.confirmed ? null : (
        <>
          {' '}
          <Badge tone="warning">{NOT_CONFIRMED}</Badge>
        </>
      )}
    </>
  );
}

function TypesTable({ types }: { types: readonly LeaveTypeDto[] }) {
  return (
    <Table caption="Leave types" className={admin.local ?? ''}>
      <thead>
        <tr>
          <Th>Name</Th>
          <Th>Key</Th>
          <Th>Paid</Th>
          <Th>Private</Th>
          <Th>Rule in force</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {types.map((t) => (
          <tr key={t.id}>
            <Th scope="row">
              <Link href={`/settings/people/leave-types/${t.id}`}>{t.name}</Link>
            </Th>
            <Td>{t.key}</Td>
            <Td>{t.paid ? 'Yes' : 'No'}</Td>
            <Td>
              {t.sensitive ? 'Yes' : 'No'}
              {t.confirmed ? null : (
                <>
                  {' '}
                  <Badge tone="warning">{DEFAULT_PLEASE_CONFIRM}</Badge>
                </>
              )}
            </Td>
            <Td>
              <RuleInForce type={t} />
            </Td>
            <Td>
              <Badge tone={LEAVE_TYPE_STATUS_TONES[t.status]}>
                {LEAVE_TYPE_STATUS_LABELS[t.status]}
              </Badge>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function YearsTable({ years, today }: { years: readonly LeaveYearDto[]; today: string }) {
  return (
    <Table caption="Leave years" className={admin.local ?? ''}>
      <thead>
        <tr>
          <Th>Label</Th>
          <Th>From</Th>
          <Th>To</Th>
          <Th>Status</Th>
          <Th align="end">
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </thead>
      <tbody>
        {years.map((y) => (
          <tr key={y.id}>
            <Th scope="row">{y.label}</Th>
            <Td nowrap>{y.startDate}</Td>
            <Td nowrap>{y.endDate}</Td>
            <Td>
              <Badge tone={y.status === 'open' ? 'success' : 'disabled'}>
                {y.status === 'open' ? 'Open' : 'Closed'}
              </Badge>
            </Td>
            <Td align="end">
              {y.status === 'open' && y.endDate < today ? (
                <CloseYearButton id={y.id} version={y.version} label={y.label} />
              ) : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function LeaveTypesPage(): Promise<React.JSX.Element> {
  const session = await requireSection('people.leave-types');
  const today = kathmanduDateString(new Date());
  const [types, years, basisSetting] = await Promise.all([
    section('view leave types', () => listLeaveTypes(session)),
    section('view leave years', () => listLeaveYears(session)),
    section('view the leave year basis', () => getSetting(session, 'people.leave.year_basis')),
  ]);
  const parsedBasis = LeaveYearBasisSchema.safeParse(
    basisSetting.ok ? basisSetting.data.value : undefined,
  );
  const basis = parsedBasis.success ? parsedBasis.data : 'fiscal_year';
  const next = yearBounds(basis, today);

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Leave types"
        description="Leave types, their rules and the leave year."
        actions={<AddLeaveTypeButton />}
      />
      <div className={styles.column}>
        <Panel title="Leave types">
          {types.ok ? <TypesTable types={types.data} /> : <SectionError message={types.message} />}
        </Panel>
        <Panel title="Leave year">
          {basisSetting.ok ? (
            <BasisForm basis={basis} version={basisSetting.data.version} />
          ) : (
            <SectionError message={basisSetting.message} />
          )}
          <OpenYearButton label={next.label} startDate={next.start} endDate={next.end} />
          {!years.ok ? (
            <SectionError message={years.message} />
          ) : years.data.length === 0 ? (
            <EmptyState title="No leave year yet" headingLevel={3}>
              Open the current leave year so balances have a year to belong to.
            </EmptyState>
          ) : (
            <YearsTable years={years.data} today={today} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
