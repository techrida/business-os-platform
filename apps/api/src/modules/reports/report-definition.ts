// A report the hub runs itself: it answers columns, rows and per-currency series inside the caller's read
// transaction (US-133, unit C03).
import type { Permission, ReportColumn, ReportFilters, ReportResult } from '@bos/contracts';

import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';

export interface ReportDefinition {
  key: string;
  title: string;
  definition: string;
  group: string;
  permission: Permission;
  groupByValues: readonly string[];
  csvColumns: readonly ReportColumn[];
  run(tx: DbTransaction, principal: Principal, filters: ReportFilters): Promise<ReportResult>;
}
