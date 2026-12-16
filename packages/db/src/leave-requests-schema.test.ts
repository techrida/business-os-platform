import { readFileSync } from 'node:fs';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { leaveRequests } from './schema/leave-requests.js';

const sql = readFileSync(new URL('../migrations/0435_leave_requests.sql', import.meta.url), 'utf8');

describe('leave requests migration and schema', () => {
  it('the Drizzle table and migration 0435 use the same names', () => {
    const table = getTableConfig(leaveRequests);
    expect(table.name).toBe('leave_requests');
    const columns = table.columns.map((column) => column.name);
    expect(columns).toContain('calendar_snapshot');
    expect(columns).toContain('reason_purged_at');
    for (const constraint of [
      ...table.foreignKeys.map((key) => key.getName()),
      ...table.uniqueConstraints.map((key) => key.getName()),
      ...table.checks.map((check) => check.name),
    ]) {
      expect(sql).toContain(`"${constraint}"`);
    }
    for (const index of table.indexes) expect(sql).toContain(`"${index.config.name}"`);
  });

  it('the migration rejects invalid spans, parts, evidence ticks and statuses', () => {
    expect(sql).toContain('"leave_requests_dates_check" CHECK ("end_date" >= "start_date")');
    expect(sql).toContain('"leave_requests_parts_check" CHECK');
    expect(sql).toContain('"leave_requests_evidence_seen_check" CHECK');
    expect(sql).toContain('"leave_requests_status_check" CHECK');
  });

  it('the reason is redacted from audit and the table is tenant scoped', () => {
    expect(sql).toContain("SELECT audit.attach('app.leave_requests', ARRAY['reason'])");
    expect(sql).toContain("SELECT app.enable_tenant_rls('app.leave_requests')");
  });
});
