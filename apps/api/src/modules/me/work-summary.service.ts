// The work summary (P7 unit H02): the registered "My work" tiles of the caller, in MY_WORK_TILE_KEYS order. A tile
// that fails is logged and left out, so one broken tile never blanks the page. H10 adds the manager's "My team"
// block: who of the direct reports is away today (from registered away sources) and how many approvals wait.
import type { MyTeamDto } from '@bos/contracts';
import { employees, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, ne } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import { ApprovalsService } from '../approvals/requests.service';
import { displayNameOf } from '../employees/employees.rules';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import {
  MY_WORK_TILE_KEYS,
  type MyTeamAwaySource,
  type MyWorkProvider,
  type MyWorkTile,
  type MyWorkTileKey,
} from './work-summary.ports';

@Injectable()
export class WorkSummaryService {
  private readonly logger = new Logger(WorkSummaryService.name);
  private readonly providers = new Map<MyWorkTileKey, MyWorkProvider>();
  private readonly awaySources = new Map<string, MyTeamAwaySource>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly line: ReportingLineService,
    private readonly approvals: ApprovalsService,
  ) {}

  /** Throws on a duplicate key, so a module registers its provider once, when it starts. */
  registerProvider(provider: MyWorkProvider): void {
    if (this.providers.has(provider.key))
      throw new Error(`work summary tile already registered: ${provider.key}`);
    this.providers.set(provider.key, provider);
  }

  /** Throws on a duplicate key, like registerProvider. */
  registerAwaySource(source: MyTeamAwaySource): void {
    if (this.awaySources.has(source.key))
      throw new Error(`team away source already registered: ${source.key}`);
    this.awaySources.set(source.key, source);
  }

  async tilesFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile[]> {
    const tiles: MyWorkTile[] = [];
    for (const key of MY_WORK_TILE_KEYS) {
      const provider = this.providers.get(key);
      if (provider === undefined) continue;
      try {
        const tile = await provider.summaryFor(principal, employeeId);
        if (tile !== null) tiles.push({ ...tile, lines: tile.lines.slice(0, 3) });
      } catch {
        this.logger.warn(`work summary tile ${key} failed`);
      }
    }
    return tiles;
  }

  /**
   * The "My team" block, or null when the caller has no employee record or no direct report today. `employeeId` was
   * read in another transaction, so this one first checks it is still the caller's own live record.
   */
  async teamFor(principal: Principal, employeeId: string | null): Promise<MyTeamDto | null> {
    if (employeeId === null) return null;
    const { scope, actor } = requestTx();
    const today = kathmanduDateString(new Date());
    const { reports, away } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [own] = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(
            scoped(scope).where(
              employees,
              and(
                eq(employees.id, employeeId),
                eq(employees.userId, principal.userId),
                ne(employees.status, 'exited'),
              ),
            ),
          );
        if (own === undefined) return { reports: [], away: [] };
        const reports = await this.line.directReportsOf(tx, scope, employeeId, today);
        if (reports.length === 0) return { reports, away: [] };
        const reportSet = new Set(reports);
        const labels = new Map<string, string>();
        const sources = [...this.awaySources.values()].sort((a, b) => a.key.localeCompare(b.key));
        for (const source of sources) {
          try {
            // A savepoint, so a source whose statement fails cannot abort the transaction the others share.
            const rows = await tx.transaction(
              async (inner) => await source.awayOn(inner, scope, reports, today),
            );
            for (const row of rows)
              if (reportSet.has(row.employeeId) && !labels.has(row.employeeId))
                labels.set(row.employeeId, row.label);
          } catch {
            this.logger.warn(`team away source ${source.key} failed`);
          }
        }
        if (labels.size === 0) return { reports, away: [] };
        const rows = await tx
          .select({
            id: employees.id,
            employeeNo: employees.employeeNo,
            legalName: employees.legalName,
            preferredName: employees.preferredName,
            userId: employees.userId,
          })
          .from(employees)
          .where(scoped(scope).where(employees, inArray(employees.id, [...labels.keys()])));
        const away = rows
          .map((row) => ({
            employee: {
              id: row.id,
              employeeNo: row.employeeNo,
              displayName: displayNameOf(row),
              userId: row.userId,
            },
            label: labels.get(row.id) ?? '',
          }))
          .sort(
            (a, b) =>
              a.employee.displayName.localeCompare(b.employee.displayName) ||
              a.employee.id.localeCompare(b.employee.id),
          );
        return { reports, away };
      },
      READ_ONLY,
    );
    if (reports.length === 0) return null;
    return { awayToday: away, approvalsWaiting: await this.approvalsWaiting() };
  }

  /** The caller's inbox count; a person with no approval step assignment gets 403 there, which counts as 0. */
  private async approvalsWaiting(): Promise<number> {
    try {
      return (await this.approvals.inboxCount()).count;
    } catch (error) {
      if (error instanceof ForbiddenException) return 0;
      throw error;
    }
  }
}
