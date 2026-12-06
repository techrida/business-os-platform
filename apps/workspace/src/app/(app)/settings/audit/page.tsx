// Settings > Audit log: every change, newest first, filtered by date, person, action and record. Paged by the API's
// opaque cursor (R-39): rows this person may not see are removed after the API's scan, so a short or empty page can
// still have older events, and only `nextCursor` says whether it does.
import type { AuditEventDto, AuditPageDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listAuditActions, listAuditEvents } from '@/lib/api-audit';
import { activeFilterLabels, clearFiltersHref, hrefWith, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { formatInstant } from '../format';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { AuditExportButton } from './_components/audit-export-button';
import { AuditFilters, type AuditFilterOption } from './_components/audit-filters';
import { auditActorLabel, auditRecordLabel, auditSummary } from './_lib/describe';
import {
  AUDIT_EMPTY_PAGE_HOPS,
  AUDIT_FILTER_SPEC,
  AUDIT_PATH,
  type AuditUrlFilters,
  exportHref,
  readAuditFilters,
  toListFilters,
} from './_lib/filters';
import audit from './audit.module.css';

export const metadata: Metadata = { title: 'Audit log · Business OS' };

const FILTER_LABELS = {
  from: { label: 'From' },
  to: { label: 'To' },
  actorId: { label: 'Person' },
  action: { label: 'Action' },
  entityType: { label: 'Record type' },
  entityId: { label: 'Record' },
} as const;

/** One page, reading on past pages whose rows were all withheld, at most `AUDIT_EMPTY_PAGE_HOPS` more times. */
async function readAuditPage(session: Session, filters: AuditUrlFilters): Promise<AuditPageDto> {
  let page = await listAuditEvents(session, toListFilters(filters));
  for (
    let hop = 0;
    hop < AUDIT_EMPTY_PAGE_HOPS && page.items.length === 0 && page.nextCursor !== null;
    hop += 1
  ) {
    page = await listAuditEvents(session, toListFilters({ ...filters, cursor: page.nextCursor }));
  }
  return page;
}

function peopleOf(rows: readonly AuditEventDto[]): AuditFilterOption[] {
  const byId = new Map<string, string>();
  for (const event of rows) {
    if (!byId.has(event.actorId)) byId.set(event.actorId, auditActorLabel(event));
  }
  return [...byId]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

function recordTypesOf(rows: readonly AuditEventDto[], selected: string | undefined): string[] {
  const types = new Set(rows.map((event) => event.entityType));
  if (selected !== undefined) types.add(selected);
  return [...types].sort();
}

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  const params = await searchParams;
  const filters = readAuditFilters(params);
  const session = await requireSection('audit-log', hrefWith(AUDIT_PATH, params, {}));
  const can = await getPermissionCheck(session);
  const canExport = can('audit.export');

  const [events, actions] = await Promise.all([
    section('view the audit log', () => readAuditPage(session, filters)),
    section('view the audit log', () => listAuditActions(session)),
  ]);
  const rows = events.ok ? events.data.items : [];
  const nextCursor = events.ok ? events.data.nextCursor : null;

  const { cursor: _cursor, ...urlFilters } = filters;
  const filterLabels = activeFilterLabels({ multi: {}, single: urlFilters }, FILTER_LABELS);

  const pager = (
    <div className={audit.pager}>
      {filters.cursor === undefined ? null : (
        <LinkButton
          variant="tertiary"
          size="small"
          href={hrefWith(AUDIT_PATH, params, { cursor: undefined })}
        >
          Back to the newest
        </LinkButton>
      )}
      {nextCursor === null ? null : (
        <LinkButton
          variant="tertiary"
          size="small"
          href={hrefWith(AUDIT_PATH, params, { cursor: nextCursor })}
        >
          Show older events
        </LinkButton>
      )}
    </div>
  );

  let content: React.ReactNode;
  if (!events.ok) {
    content = <SectionError message={events.message} />;
  } else if (rows.length === 0 && nextCursor !== null) {
    content = (
      <>
        <EmptyState
          icon="shield-check"
          headingLevel={2}
          title="No events you may see on this page"
        />
        {pager}
      </>
    );
  } else if (rows.length === 0) {
    const filtered = filterLabels.length > 0;
    content = (
      <>
        <EmptyState
          icon="shield-check"
          headingLevel={2}
          title={
            filters.cursor !== undefined
              ? 'No older events'
              : filtered
                ? 'No events match these filters'
                : 'Nothing recorded yet'
          }
          action={
            filters.cursor === undefined && filtered ? (
              <LinkButton
                variant="tertiary"
                size="small"
                href={clearFiltersHref(AUDIT_PATH, params, AUDIT_FILTER_SPEC)}
              >
                Clear filters
              </LinkButton>
            ) : undefined
          }
        >
          {filters.cursor === undefined && filtered ? filterLabels.join('; ') : null}
        </EmptyState>
        {pager}
      </>
    );
  } else {
    content = (
      <>
        <Table caption="Audit events, newest first" minWidth={880}>
          <thead>
            <tr>
              <Th>When</Th>
              <Th>Who</Th>
              <Th>Action</Th>
              <Th>Record</Th>
              <Th>Summary</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((event) => (
              <tr key={event.id}>
                <Th scope="row" className={admin.rowHead}>
                  <Link href={`${AUDIT_PATH}/${event.id}`}>{formatInstant(event.occurredAt)}</Link>
                </Th>
                <Td>
                  <Link
                    href={hrefWith(AUDIT_PATH, params, {
                      actorId: event.actorId,
                      cursor: undefined,
                    })}
                  >
                    {auditActorLabel(event)}
                  </Link>
                </Td>
                <Td nowrap>{event.action}</Td>
                <Td>
                  <CellTitle
                    title={
                      <Link
                        href={hrefWith(AUDIT_PATH, params, {
                          entityType: event.entityType,
                          entityId: event.entityId,
                          cursor: undefined,
                        })}
                      >
                        {event.entityType}
                      </Link>
                    }
                    meta={event.entityId}
                  />
                </Td>
                <Td>{auditSummary(event)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        {pager}
      </>
    );
  }

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Newest first. Each change is kept and cannot be edited."
        actions={
          canExport ? (
            <span className={audit.exportAction}>
              <AuditExportButton href={exportHref(filters)} />
            </span>
          ) : undefined
        }
      />
      <div className={styles.column}>
        {filters.entityId === undefined ? null : (
          <p className={audit.recordFilter}>
            {`Showing the history of ${auditRecordLabel({ entityType: filters.entityType ?? '', entityId: filters.entityId }).trim()}. `}
            <Link
              href={hrefWith(AUDIT_PATH, params, {
                entityType: undefined,
                entityId: undefined,
                cursor: undefined,
              })}
            >
              Show all events
            </Link>
          </p>
        )}
        <AuditFilters
          from={filters.from ?? ''}
          to={filters.to ?? ''}
          actorId={filters.actorId ?? ''}
          action={filters.action ?? ''}
          entityType={filters.entityType ?? ''}
          people={peopleOf(rows)}
          actions={actions.ok ? actions.data : []}
          recordTypes={recordTypesOf(rows, filters.entityType)}
        />
        {content}
      </div>
    </Page>
  );
}
