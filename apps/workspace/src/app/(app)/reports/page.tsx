import type { ReportListItem, ReportTileDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Page, PageHeader } from '@/components/ui/page';
import { failureOf } from '@/lib/api-kernel';
import { listReportTiles, listReports } from '@/lib/api-reports';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant, type Grants } from '@/lib/grants';

import { ExecutiveTiles } from './_components/executive-tiles';
import { ReportCard } from './_components/report-card';
import styles from './_components/reports.module.css';
import { groupReports } from './_lib/model';
import { tileCards } from './_lib/tiles';

export const metadata: Metadata = { title: 'Reports · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ReportsPage() {
  const session = await requireStaffSession('/reports');

  let items: ReportListItem[] = [];
  let tiles: ReportTileDto[] = [];
  let grants: Grants = new Map();
  let problem: ReturnType<typeof failureOf> | null = null;
  try {
    [items, grants, tiles] = await Promise.all([
      listReports(session),
      getGrants(session),
      // A tile failure hides the tiles, never the page.
      listReportTiles(session).catch(() => []),
    ]);
  } catch (err) {
    problem = failureOf(err);
  }

  const cards = tileCards(tiles, items);

  if (problem !== null) {
    return (
      <Page>
        <PageHeader title="Reports" />
        <ExecutiveTiles cards={cards} />
        <Alert
          tone={problem.status === 403 ? 'info' : 'error'}
          role="alert"
          title="Reports could not be loaded"
          actions={problem.status === 403 ? null : <Link href="/reports">Reload reports</Link>}
        >
          {problem.message}
        </Alert>
      </Page>
    );
  }

  const groups = groupReports(items, hasGrant(grants, 'reports.commercial.read'));
  return (
    <Page>
      <PageHeader title="Reports" />
      <ExecutiveTiles cards={cards} />
      {groups.length === 0 ? (
        <EmptyState
          title="You have no reports yet. Ask an administrator for access."
          icon="trending-up"
        />
      ) : (
        <div className={styles.groups}>
          {groups.map((group) => (
            <section
              key={group.key}
              aria-labelledby={`reports-${group.key}`}
              className={styles.group}
            >
              <h2 id={`reports-${group.key}`} className={styles.heading}>
                {group.heading}
              </h2>
              <div className={styles.grid}>
                {group.cards.map((card) => (
                  <ReportCard
                    key={card.key}
                    title={card.title}
                    definition={card.definition}
                    href={card.href}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </Page>
  );
}
