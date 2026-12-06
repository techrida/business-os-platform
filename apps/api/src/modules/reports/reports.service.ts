// The reports hub (US-133, unit C03): a registry of report definitions and links that other modules fill at start,
// the list of what the caller may open, and one report run in a read-only transaction.
import type { ReportFilters, ReportListItem, ReportResult } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../platform/db/db.module';
import type { ReportDefinition } from './report-definition';
import type { ReportLink } from './report-link';
import type { ReportGroup } from './reports.rules';
import { ReportsCaller } from './reports.caller';

const REPORT_KEY = /^[a-z][a-z0-9_]{1,39}$/;

@Injectable()
export class ReportsService {
  private readonly definitions = new Map<string, ReportDefinition>();
  private readonly links = new Map<string, ReportLink>();
  private readonly groups = new Map<string, ReportGroup>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: ReportsCaller,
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
    throw new Error('not implemented');
  }

  get(_key: string, _filters: ReportFilters): Promise<ReportResult> {
    throw new Error('not implemented');
  }

  private assertNewKey(key: string): void {
    if (!REPORT_KEY.test(key)) throw new Error(`report key ${key} is not snake_case`);
    if (this.definitions.has(key) || this.links.has(key)) {
      throw new Error(`report ${key} registered twice`);
    }
  }
}
