// The reports hub (US-133, unit C03): a registry of report definitions and links that other modules fill at start,
// the list of what the caller may open, and one report run in a read-only transaction.
import type { ReportFilters, ReportListItem, ReportResult } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import { AuditService } from '../../platform/audit/audit.service';
import type { ReportDefinition } from './report-definition';
import type { ReportLink } from './report-link';
import {
  forbidden,
  invalidGroupBy,
  listItemsFor,
  reportNotFound,
  type ReportGroup,
} from './reports.rules';
import { ReportsCaller } from './reports.caller';
import { reportCsv } from './report-csv';
import { kathmanduDay } from '../receivables/receivables.rules';

const REPORT_KEY = /^[a-z][a-z0-9_]{1,39}$/;

@Injectable()
export class ReportsService {
  private readonly definitions = new Map<string, ReportDefinition>();
  private readonly links = new Map<string, ReportLink>();
  private readonly groups = new Map<string, ReportGroup>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ReportsCaller,
    private readonly audit: AuditService,
  ) {}

  registerReport(definition: ReportDefinition): void {
    this.assertNewKey(definition.key);
    this.definitions.set(definition.key, definition);
  }

  registerLink(link: ReportLink): void {
    this.assertNewKey(link.key);
    this.links.set(link.key, link);
  }

  registerGroup(group: ReportGroup): void {
    if (this.groups.has(group.key)) {
      throw new Error(`report group ${group.key} registered twice`);
    }
    this.groups.set(group.key, group);
  }

  list(): ReportListItem[] {
    const { principal } = this.caller.current();
    return listItemsFor(principal, this.definitions, this.links, this.groups);
  }

  /** A GET: one read-only transaction, no row lock. */
  get(key: string, filters: ReportFilters): Promise<ReportResult> {
    const { scope, actor, principal } = this.caller.current();
    const def = this.definitions.get(key);
    if (def === undefined) throw reportNotFound();
    if (!principal.grants.has(def.permission) || principal.status !== 'active') throw forbidden();
    if (filters.groupBy !== undefined && !def.groupByValues.includes(filters.groupBy)) {
      throw invalidGroupBy(def.groupByValues);
    }
    return withTx(this.db, scope, actor, (tx) => def.run(tx, principal, filters), READ_ONLY);
  }

  /** The same report as CSV, for a holder of its permission and `reports.export`; the export is audited. */
  async exportCsv(key: string, filters: ReportFilters): Promise<{ filename: string; csv: string }> {
    const { scope, actor, principal } = this.caller.current();
    const def = this.definitions.get(key);
    if (def === undefined) throw reportNotFound();
    if (
      !principal.grants.has(def.permission) ||
      !principal.grants.has('reports.export') ||
      principal.status !== 'active'
    ) {
      throw forbidden();
    }
    if (filters.groupBy !== undefined && !def.groupByValues.includes(filters.groupBy)) {
      throw invalidGroupBy(def.groupByValues);
    }
    // Not READ_ONLY: the export writes its audit event; it takes no lock.
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await def.run(tx, principal, filters);
      await this.audit.record(tx, {
        action: 'report.exported',
        entityType: 'reports',
        entityId: principal.userId,
        meta: { key, filters, rowCount: result.rowCount },
      });
      return {
        filename: `${key}-${kathmanduDay(new Date())}.csv`,
        csv: reportCsv(def.csvColumns, result.rows),
      };
    });
  }

  private assertNewKey(key: string): void {
    if (!REPORT_KEY.test(key)) throw new Error(`report key ${key} is not snake_case`);
    if (this.definitions.has(key) || this.links.has(key)) {
      throw new Error(`report ${key} registered twice`);
    }
  }
}
