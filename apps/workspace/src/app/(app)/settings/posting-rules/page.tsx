import type { Metadata } from 'next';
import { randomUUID } from 'node:crypto';

import {
  POSTING_EVENT_TYPES,
  type ApprovalRequestDto,
  type PostingEventPickDto,
  type PostingPreviewDto,
} from '@bos/contracts';

import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { EmptyState } from '@/components/ui/empty-state';
import { LinkButton } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getPermissionCheck } from '@/lib/live-permissions';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { todayInKathmandu } from '../format';
import { requireSection } from '../guard';
import { section, type Section } from '../section';
import { SectionError } from '../ui';
import { EventTypeFilter } from './event-type-filter';
import { CreateDraftButton } from './create-draft-button';
import { PostingPreviewPane } from './posting-preview-pane';
import { RuleEditor } from './rule-editor';
import {
  accountMap,
  activeSet,
  openSet,
  postableAccounts,
  ruleEventTypes,
  rulesOf,
  shownSet,
  eventTypeLabel,
} from './_lib/rules-model';
import { RuleSetView, RuleTable } from './rule-set-view';
import { SubmitRuleSetDialog } from './submit-rule-set-dialog';

export const metadata: Metadata = { title: 'Posting rules · Business OS' };
export const dynamic = 'force-dynamic';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PostingRulesPage({
  searchParams,
}: {
  searchParams: Promise<{ set?: string; event?: string; q?: string; doc?: string }>;
}) {
  const session = await requireSection('posting-rules');
  const permissions = await getPermissionCheck(session);
  const canWrite = permissions('gl.rules.write');
  const canRead = permissions('gl.account.read');
  const params = await searchParams;
  const sets = await section('view posting rules', async () => {
    const { listRuleSets } = await import('@/lib/api-gl-rules');
    return listRuleSets(session);
  });

  if (!sets.ok) {
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <PageHeader
          title="Posting rules"
          description="Which accounts each kind of document posts to."
        />
        <div className={styles.column}>
          <Panel title="Rule sets">
            <SectionError message={sets.message} />
          </Panel>
        </div>
      </Page>
    );
  }

  const active = activeSet(sets.data);
  const open = openSet(sets.data);
  const shown = shownSet(sets.data, params.set);
  const headerActions = canWrite ? (
    <>
      {sets.data.length === 0 ? (
        <CreateDraftButton from="template" label="Create from default rules" />
      ) : null}
      {open === null && active !== null ? (
        <CreateDraftButton from="active" label="Edit draft" />
      ) : null}
      {open?.status === 'draft' && shown?.id !== open.id ? (
        <LinkButton variant="secondary" href={`/settings/posting-rules?set=${open.id}`}>
          Edit draft
        </LinkButton>
      ) : null}
      {shown?.status === 'draft' ? (
        <SubmitRuleSetDialog set={shown} today={todayInKathmandu()} />
      ) : null}
    </>
  ) : undefined;

  if (sets.data.length === 0) {
    return (
      <Page className={admin.page}>
        <BackToSettings />
        <PageHeader
          title="Posting rules"
          description="Which accounts each kind of document posts to."
          actions={headerActions}
        />
        <div className={styles.column}>
          <Panel title="Rule sets">
            <EmptyState title="No posting rules yet" headingLevel={3}>
              Create the first set from the default rules.
            </EmptyState>
          </Panel>
        </div>
      </Page>
    );
  }

  if (shown === null) return null;

  const [detail, accounts] = await Promise.all([
    section('view the rules of this set', async () => {
      const { getRuleSet } = await import('@/lib/api-gl-rules');
      return getRuleSet(session, shown.id);
    }),
    canRead
      ? section('view the chart of accounts', async () => {
          const { listGlAccounts } = await import('@/lib/api-gl');
          return listGlAccounts(session);
        })
      : Promise.resolve({ ok: true as const, data: [] }),
  ]);
  const eventTypes = detail.ok
    ? (() => {
        const existing = ruleEventTypes(detail.data.rules);
        if (shown.status !== 'draft') return existing;
        const known = new Set(existing);
        return [
          ...existing,
          ...POSTING_EVENT_TYPES.filter(
            (eventType) => eventType.components.length > 0 && !known.has(eventType.eventType),
          ).map((eventType) => eventType.eventType),
        ].sort((a, b) => eventTypeLabel(a).localeCompare(eventTypeLabel(b)) || a.localeCompare(b));
      })()
    : [];
  const event =
    params.event !== undefined && eventTypes.includes(params.event)
      ? params.event
      : (eventTypes[0] ?? null);
  const accountRows = accounts.ok ? accounts.data : [];

  let approval: { approval: ApprovalRequestDto | 'failed' | null; canDecide: boolean } | null =
    null;
  if (shown.status === 'pending_approval') {
    const { loadRecordApproval } = await import('@/lib/record-approval.server');
    approval = await loadRecordApproval(session, shown.approvalRequestId);
  }

  const docId = params.doc !== undefined && GUID.test(params.doc) ? params.doc : undefined;
  let picks: Section<PostingEventPickDto[]> | null = null;
  let preview: Section<PostingPreviewDto> | null = null;
  if (canRead && event !== null) {
    picks = await section('view stored documents', async () => {
      const { listPostingEvents } = await import('@/lib/api-gl-rules');
      return listPostingEvents(session, { eventType: event, ...(params.q ? { q: params.q } : {}) });
    });
    if (docId !== undefined) {
      preview = await section('preview a posting', async () => {
        const { previewPosting } = await import('@/lib/api-gl-rules');
        return previewPosting(
          session,
          { postingEventId: docId, ruleSetId: shown.id },
          randomUUID(),
        );
      });
    }
  }

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Posting rules"
        description="Which accounts each kind of document posts to."
        actions={headerActions}
      />
      <div className={styles.column}>
        <RuleSetView sets={sets.data} shown={shown} />
        {shown.status === 'pending_approval' && approval !== null ? (
          <RecordApprovalPanel
            approval={approval.approval}
            canDecide={approval.canDecide}
            idempotencyKey={randomUUID()}
            reloadHref={`/settings/posting-rules?set=${shown.id}`}
            title="Approval"
          />
        ) : null}
        <Panel
          title="Rules"
          description="Each line says which side and which account a part of the document posts to."
        >
          {!detail.ok ? (
            <SectionError message={detail.message} />
          ) : event === null ? (
            <EmptyState title="This set has no rules" headingLevel={3} />
          ) : (
            <>
              <EventTypeFilter eventTypes={eventTypes} value={event} setId={shown.id} />
              {canWrite && shown.status === 'draft' ? (
                <RuleEditor
                  key={`${detail.data.id}:${event}`}
                  ruleSet={detail.data}
                  eventType={event}
                  accounts={postableAccounts(accountRows)}
                />
              ) : (
                <RuleTable
                  rules={rulesOf(detail.data.rules, event)}
                  accounts={accountMap(accountRows)}
                />
              )}
            </>
          )}
        </Panel>
        {canRead && event !== null && picks !== null ? (
          <PostingPreviewPane
            setId={shown.id}
            event={event}
            q={params.q ?? ''}
            picks={picks}
            selectedId={docId ?? null}
            preview={preview}
          />
        ) : null}
      </div>
    </Page>
  );
}
