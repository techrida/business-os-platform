import { p5Date, TimesheetStatusSchema } from '@bos/contracts';
import { Alert } from '@/components/ui/alert';
import { Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { ApiError } from '@/lib/api';
import { getInboxPage } from '@/lib/api-kernel';
import { getPmProject, listWorkItems } from '@/lib/api-pm';
import {
  getWorkdaySettings,
  listTimesheetEntries,
  listTimesheetProjects,
} from '@/lib/api-timesheets';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { todayInKathmandu } from '../settings/format';
import { approvalRow, read, returnedReason, loggableProjectOptions } from './data';
import { MyTime } from './_components/my-time';
import { Approvals } from './_components/approvals';
import type { EntryRow } from './types';

export const dynamic = 'force-dynamic';

type Query = { tab?: string; from?: string; to?: string; status?: string; offset?: string };

function week(today: string) {
  const start = new Date(today + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export default async function TimesheetsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const session = await requireStaffSession('/timesheets');
  const [grants, inbox] = await Promise.all([
    getGrants(session),
    read('timesheet approvals', async () => {
      try {
        return await getInboxPage(session, { documentType: ['timesheet_entry'], limit: 100 });
      } catch (error) {
        if (error instanceof ApiError && error.status === 403) return null;
        throw error;
      }
    }),
  ]);
  // The inbox answers an empty list rather than 403 to some non-approvers (Sales), so an empty inbox shows the tab
  // only to a holder of the approval grant. A Project Manager without it still sees the entries waiting on them.
  const showApprovals =
    inbox.ok &&
    inbox.data !== null &&
    (inbox.data.items.length > 0 || hasGrant(grants, 'approvals.requests.act'));
  const approvals = showApprovals && query.tab === 'approvals';
  const today = todayInKathmandu();
  const defaults = week(today);
  const from = p5Date.safeParse(query.from).data ?? defaults.from;
  const to = p5Date.safeParse(query.to).data ?? defaults.to;
  const status = TimesheetStatusSchema.safeParse(query.status).data;
  const offset = /^\d+$/.test(query.offset ?? '') ? Math.min(Number(query.offset), 1000000) : 0;
  const mineParams = new URLSearchParams({ tab: 'mine', from, to, ...(status ? { status } : {}) });
  const mineHref = '/timesheets?' + mineParams.toString();
  const approvalsHref = '/timesheets?tab=approvals';

  return (
    <Page>
      <PageHeader
        title="Timesheets"
        description="Record time spent on projects and track its approval."
      />
      <TabNav
        label="Timesheets"
        items={[
          { href: mineHref, label: 'My time' },
          ...(showApprovals ? [{ href: approvalsHref, label: 'Approvals' }] : []),
        ]}
        activeHref={approvals ? approvalsHref : mineHref}
      />
      {!inbox.ok && (
        <Alert tone="error" role="alert">
          {inbox.message}
        </Alert>
      )}
      {approvals && inbox.ok && inbox.data ? (
        <Approvals
          rows={await Promise.all(inbox.data.items.map((item) => approvalRow(session, item)))}
          total={inbox.data.total}
          canDecide={hasGrant(grants, 'timesheet.read')}
        />
      ) : (
        await (async () => {
          const canWrite = hasGrant(grants, 'timesheet.write');
          const [settings, entries, projects, me] = await Promise.all([
            read('workday settings', () => getWorkdaySettings(session)),
            read('your timesheet entries', () =>
              listTimesheetEntries(session, {
                from,
                to,
                status: status ? [status] : undefined,
                limit: 50,
                offset,
              }),
            ),
            canWrite
              ? read('projects', () => listTimesheetProjects(session))
              : Promise.resolve({ ok: true as const, data: [] }),
            getMeOrNull(session.accessToken),
          ]);
          const options = projects.ok ? loggableProjectOptions(projects.data, me?.id) : [];
          const rows: EntryRow[] = [];
          const canCost = hasGrant(grants, 'timesheet.cost.read');
          if (entries.ok) {
            const projectIds = [...new Set(entries.data.items.map((entry) => entry.projectId))];
            const details = new Map(
              await Promise.all(
                projectIds.map(async (id) => {
                  const project = projects.ok ? projects.data.find((p) => p.id === id) : undefined;
                  const [resolved, workItems] = await Promise.all([
                    project
                      ? Promise.resolve(project)
                      : getPmProject(session, id).catch(() => null),
                    entries.data.items.some((e) => e.projectId === id && e.workItemId)
                      ? listWorkItems(session, id).catch(() => [])
                      : Promise.resolve([]),
                  ]);
                  return [id, { project: resolved, workItems }] as const;
                }),
              ),
            );
            rows.push(
              ...(await Promise.all(
                entries.data.items.map(async (entry) => {
                  const detail = details.get(entry.projectId);
                  const safeEntry = { ...entry };
                  if (!canCost) {
                    delete safeEntry.costCurrency;
                    delete safeEntry.frozenCostRate;
                    delete safeEntry.computedCost;
                    delete safeEntry.frozenBillableRate;
                    delete safeEntry.computedBillableAmount;
                  }
                  return {
                    ...safeEntry,
                    projectCode: detail?.project?.code ?? 'Unavailable project',
                    workItemName: entry.workItemId
                      ? (detail?.workItems.find((item) => item.id === entry.workItemId)?.name ??
                        'Unavailable work item')
                      : null,
                    reason: await returnedReason(session, entry),
                  };
                }),
              )),
            );
          }
          return (
            <MyTime
              today={today}
              settings={settings}
              entries={
                entries.ok ? { ok: true, data: { rows, total: entries.data.total } } : entries
              }
              projects={options}
              projectError={projects.ok ? undefined : projects.message}
              canWrite={canWrite}
              canSubmit={hasGrant(grants, 'timesheet.submit')}
              canCost={canCost}
              from={from}
              to={to}
              status={status ?? ''}
              offset={offset}
              draftOwner={session.sub}
            />
          );
        })()
      )}
    </Page>
  );
}
