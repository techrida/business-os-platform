// A project's billing rates (P7 C22): the hourly rates T&M time is billed at before the rate card.
import { p5Id } from '@bos/contracts';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { Alert } from '@/components/ui/alert';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { listBillingRates } from '@/lib/api-billing';
import { getPmProject, resolveProjectTeam } from '@/lib/api-pm';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';

import { AddRateDialog } from './_components/add-rate-dialog';
import { BillingRatesTable } from './_components/billing-rates-table';

export const dynamic = 'force-dynamic';

function kathmanduToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kathmandu',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export default async function BillingRatesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const projectId = p5Id.safeParse(id);
  if (!projectId.success) notFound();
  const path = `/projects/${id}/billing-rates`;
  const session = await requireStaffSession(path);
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'project.billing_rates.manage')) {
    return (
      <Alert tone="info" role="alert" title="Your roles do not include billing rates">
        Ask an administrator if you need to set project rates.
      </Alert>
    );
  }

  let loaded;
  try {
    const [rates, project, me, numberSystems] = await Promise.all([
      listBillingRates(session, projectId.data),
      getPmProject(session, projectId.data),
      getMeOrNull(session.accessToken),
      getNumberSystems(),
    ]);
    const team = me ? await resolveProjectTeam(session, project, me) : [];
    loaded = { rates, project, team, numberSystems };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Alert
        tone="error"
        role="alert"
        title="Billing rates did not load"
        actions={<Link href={path}>Try again</Link>}
      >
        {error instanceof Error ? error.message : 'Something went wrong.'}
      </Alert>
    );
  }

  const { rates, project, team, numberSystems } = loaded;
  return (
    <Panel
      title="Billing rates"
      actions={
        <AddRateDialog
          projectId={id}
          people={team.map((m) => ({ id: m.userId, name: m.displayName }))}
          currency={project.currency}
          today={kathmanduToday()}
        />
      }
    >
      <BillingRatesTable projectId={id} rates={rates} numberSystems={numberSystems} />
    </Panel>
  );
}
