import type { FiscalPeriodStatus } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { HubLayout } from '@/components/ui/hub-layout';
import { Panel } from '@/components/ui/panel';
import { getCloseChecklist } from '@/lib/api-gl-close';
import { listFiscalYears } from '@/lib/api-gl-periods';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { CloseChecklist } from './_components/close-checklist';
import { HardCloseButton } from './_components/hard-close-button';
import { YearCloseCard } from './_components/year-close-card';
import { closeFailure } from './_lib/failure';

export const metadata: Metadata = { title: 'Close checklist · Business OS' };
export const dynamic = 'force-dynamic';

const STATUS_LABEL: Record<
  FiscalPeriodStatus,
  { label: string; tone: 'success' | 'warning' | 'neutral' }
> = {
  open: { label: 'Open', tone: 'success' },
  soft_closed: { label: 'Soft closed', tone: 'warning' },
  hard_closed: { label: 'Hard closed', tone: 'neutral' },
};

export default async function CloseChecklistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/accounting/periods/${id}/close`);
  const can = await getPermissionCheck(session);
  const canClose = can('gl.period.close');

  let problem: ReturnType<typeof closeFailure> | null = null;
  let checklist: Awaited<ReturnType<typeof getCloseChecklist>> | null = null;
  let year: Awaited<ReturnType<typeof listFiscalYears>>[number] | undefined;
  try {
    checklist = await getCloseChecklist(session, id);
    const years = await listFiscalYears(session);
    year = years.find((y) => y.id === checklist!.period.fiscalYearId);
  } catch (err) {
    problem = closeFailure(err, 'load');
  }

  if (problem || !checklist) {
    return (
      <HubLayout
        entryId="finance.period-close"
        title="Close checklist"
        activeHref="/accounting/close"
        can={can}
      >
        <Alert
          tone={problem?.status === 403 ? 'info' : 'error'}
          role="alert"
          actions={
            problem?.status === 403 ? null : (
              <a href={`/accounting/periods/${id}/close`}>Reload this page</a>
            )
          }
        >
          {problem?.message ?? 'The close checklist could not be loaded.'}
        </Alert>
      </HubLayout>
    );
  }

  const status = STATUS_LABEL[checklist.period.status];
  const isLastMonth = checklist.period.periodNo === 12;
  const missingChecks = checklist.items
    .filter((item) => !item.checkInstalled)
    .map((item) => item.label);

  return (
    <HubLayout
      entryId="finance.period-close"
      title="Close checklist"
      activeHref="/accounting/close"
      can={can}
      actions={
        canClose ? (
          <HardCloseButton
            period={checklist.period}
            canHardClose={checklist.canHardClose}
            missingChecks={missingChecks}
          />
        ) : undefined
      }
    >
      <Panel
        title={checklist.period.name}
        description={`${checklist.period.startDate} to ${checklist.period.endDate}`}
        actions={<Badge tone={status.tone}>{status.label}</Badge>}
      >
        {checklist.period.status === 'open' ? (
          <Alert
            tone="info"
            role="status"
            actions={<Link href="/accounting/periods">Periods</Link>}
          >
            Soft close the month on the Periods page before signing the checklist.
          </Alert>
        ) : null}
        <CloseChecklist
          checklist={checklist}
          canSign={canClose && checklist.period.status === 'soft_closed'}
        />
      </Panel>
      {isLastMonth && year ? <YearCloseCard year={year} canClose={canClose} /> : null}
    </HubLayout>
  );
}
