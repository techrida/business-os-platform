import { describe, expect, it } from 'vitest';

import {
  REPORT_LAYOUT_KINDS as DB_REPORT_LAYOUT_KINDS,
  REPORT_LAYOUT_LINE_KINDS as DB_REPORT_LAYOUT_LINE_KINDS,
  REPORT_LAYOUT_STATUSES as DB_REPORT_LAYOUT_STATUSES,
} from '../../../db/src/schema/gl-reports.js';
import {
  GlStatementExportBodySchema,
  GlStatementQuerySchema,
  StatementQuerySchema as CustomerStatementQuerySchema,
} from '../index.js';
import {
  BalanceSheetExportBodySchema,
  BalanceSheetQuerySchema,
  CreateReportLayoutBodySchema,
  REPORT_LAYOUT_KINDS,
  REPORT_LAYOUT_LINE_KINDS,
  REPORT_LAYOUT_STATUSES,
  SaveReportLayoutBodySchema,
  StatementQuerySchema,
} from './reports.js';

describe('statement and report layout contracts', () => {
  it('keeps GL and customer statement queries distinct in the package barrel', () => {
    const period = { from: '2025-07-17', to: '2025-08-16' };
    const comparison = { ...period, compareFrom: '2025-06-17', compareTo: '2025-07-16' };

    expect(CustomerStatementQuerySchema.safeParse(period).success).toBe(true);
    expect(CustomerStatementQuerySchema.safeParse(comparison).success).toBe(false);
    expect(GlStatementQuerySchema.safeParse(comparison).success).toBe(true);
  });

  it('parses statement queries and layout bodies strictly', () => {
    const statement = { from: '2025-07-17', to: '2025-08-16' };
    const balanceSheet = { asOf: '2025-08-16' };

    expect(StatementQuerySchema.safeParse(statement).success).toBe(true);
    expect(StatementQuerySchema.safeParse({ ...statement, export: '1' }).success).toBe(false);
    expect(GlStatementExportBodySchema.safeParse(statement).success).toBe(true);
    expect(GlStatementExportBodySchema.safeParse({ ...statement, extra: true }).success).toBe(
      false,
    );
    expect(
      StatementQuerySchema.safeParse({ ...statement, extra: true }).success,
    ).toBe(false);
    expect(BalanceSheetQuerySchema.safeParse(balanceSheet).success).toBe(true);
    expect(BalanceSheetQuerySchema.safeParse({ ...balanceSheet, export: '1' }).success).toBe(
      false,
    );
    expect(BalanceSheetExportBodySchema.safeParse(balanceSheet).success).toBe(true);
    expect(
      BalanceSheetExportBodySchema.safeParse({ ...balanceSheet, extra: true }).success,
    ).toBe(false);
    expect(
      CreateReportLayoutBodySchema.safeParse({ kind: 'profit_and_loss', name: 'P&L', extra: true })
        .success,
    ).toBe(false);

    const line = {
      lineNo: 1,
      label: 'Income',
      parentLineNo: null,
      kind: 'accounts',
      selector: { types: ['income'] },
      sign: -1,
    };
    expect(
      SaveReportLayoutBodySchema.safeParse({ expectedVersion: 1, name: 'P&L', lines: [line] })
        .success,
    ).toBe(true);
    expect(
      SaveReportLayoutBodySchema.safeParse({
        expectedVersion: 1,
        name: 'P&L',
        lines: [{ ...line, sign: 2 }],
      }).success,
    ).toBe(false);
    expect(
      SaveReportLayoutBodySchema.safeParse({
        expectedVersion: 1,
        name: 'P&L',
        lines: [line],
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('repeats the database enum lists', () => {
    expect(REPORT_LAYOUT_KINDS).toEqual(DB_REPORT_LAYOUT_KINDS);
    expect(REPORT_LAYOUT_STATUSES).toEqual(DB_REPORT_LAYOUT_STATUSES);
    expect(REPORT_LAYOUT_LINE_KINDS).toEqual(DB_REPORT_LAYOUT_LINE_KINDS);
  });
});
