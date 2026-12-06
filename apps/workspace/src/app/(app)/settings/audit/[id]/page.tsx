// One audit event: what changed, who changed it and the record before and after, with a link to the record's whole
// history. The id is the audit row id; a missing event and one withheld from this person are the same 404.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { LinkButton } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';
import { RecordHistoryLink } from '@/components/ui/record-history-link';
import { getAuditEvent } from '@/lib/api-audit';
import { getPermissionCheck } from '@/lib/live-permissions';

import admin from '../../admin.module.css';
import { formatInstant } from '../../format';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';
import { AuditEventDiff } from '../_components/audit-event-diff';
import { auditActorLabel, auditRecordLabel, auditSummary } from '../_lib/describe';
import audit from '../audit.module.css';

export const metadata: Metadata = { title: 'Audit event · Business OS' };

export default async function AuditEventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,18}$/.test(id)) notFound();
  const session = await requireSection('audit-log', `/settings/audit/${id}`);
  const can = await getPermissionCheck(session);
  const result = await section('view the audit log', () => getAuditEvent(session, id));
  if (result.ok && result.data === null) notFound();

  const back = (
    <LinkButton variant="tertiary" size="small" href="/settings/audit">
      Back to the audit log
    </LinkButton>
  );
  if (!result.ok) {
    return (
      <Page className={admin.page}>
        {back}
        <PageHeader title="Audit event" />
        <SectionError message={result.message} />
      </Page>
    );
  }
  const event = result.data;
  if (event === null) notFound();
  return (
    <Page className={admin.page}>
      {back}
      <PageHeader
        title={event.action}
        description={`${formatInstant(event.occurredAt)} · ${auditActorLabel(event)}`}
      />
      <dl className={audit.facts}>
        <dt>Record</dt>
        <dd>{auditRecordLabel(event)}</dd>
        <dt>Summary</dt>
        <dd>{auditSummary(event)}</dd>
        <dt>Network address</dt>
        <dd>{event.ip ?? '-'}</dd>
        <dt>Request id</dt>
        <dd>{event.correlationId}</dd>
      </dl>
      <RecordHistoryLink entityType={event.entityType} entityId={event.entityId} can={can} />
      <AuditEventDiff before={event.before} after={event.after} />
    </Page>
  );
}
