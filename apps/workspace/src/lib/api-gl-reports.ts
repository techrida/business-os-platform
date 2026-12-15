import 'server-only';

import {
  BalanceSheetExportBodySchema,
  BalanceSheetQuerySchema,
  CreateReportLayoutBodySchema,
  GlStatementExportBodySchema,
  GlStatementQuerySchema,
  ReportLayoutDetailDtoSchema,
  ReportLayoutDtoSchema,
  ReportLayoutListQuerySchema,
  SaveReportLayoutBodySchema,
  StatementDtoSchema,
  VersionBodySchema,
  type BalanceSheetQuery,
  type BalanceSheetExportBody,
  type CreateReportLayoutBody,
  type ReportLayoutDetailDto,
  type ReportLayoutDto,
  type ReportLayoutListQuery,
  type SaveReportLayoutBody,
  type StatementDto,
  type GlStatementQuery,
  type GlStatementExportBody,
  type VersionBody,
} from '@bos/contracts';

import { call, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';

export function getProfitAndLoss(session: Session, query: GlStatementQuery): Promise<StatementDto> {
  return call(
    session,
    listQuery(`${ROOT}/reports/profit-and-loss`, GlStatementQuerySchema.parse(query)),
    StatementDtoSchema,
  );
}

export function getBalanceSheet(session: Session, query: BalanceSheetQuery): Promise<StatementDto> {
  return call(
    session,
    listQuery(`${ROOT}/reports/balance-sheet`, BalanceSheetQuerySchema.parse(query)),
    StatementDtoSchema,
  );
}

export function exportProfitAndLoss(
  session: Session,
  body: GlStatementExportBody,
): Promise<StatementDto> {
  return call(
    session,
    `${ROOT}/reports/profit-and-loss/export`,
    StatementDtoSchema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(GlStatementExportBodySchema.parse(body)),
    },
  );
}

export function exportBalanceSheet(
  session: Session,
  body: BalanceSheetExportBody,
): Promise<StatementDto> {
  return call(session, `${ROOT}/reports/balance-sheet/export`, StatementDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(BalanceSheetExportBodySchema.parse(body)),
  });
}

export function listReportLayouts(
  session: Session,
  query?: ReportLayoutListQuery,
): Promise<ReportLayoutDto[]> {
  const path = listQuery(`${ROOT}/report-layouts`, ReportLayoutListQuerySchema.parse(query ?? {}));
  return call(session, path, ReportLayoutDtoSchema.array());
}

export function getReportLayout(session: Session, id: string): Promise<ReportLayoutDetailDto> {
  return call(session, `${ROOT}/report-layouts/${seg(id)}`, ReportLayoutDetailDtoSchema);
}

export function createReportLayout(
  session: Session,
  body: CreateReportLayoutBody,
  key: string,
): Promise<ReportLayoutDetailDto> {
  return call(
    session,
    `${ROOT}/report-layouts`,
    ReportLayoutDetailDtoSchema,
    jsonInit('POST', CreateReportLayoutBodySchema.parse(body), key),
  );
}

export function saveReportLayout(
  session: Session,
  id: string,
  body: SaveReportLayoutBody,
  key: string,
): Promise<ReportLayoutDetailDto> {
  return call(
    session,
    `${ROOT}/report-layouts/${seg(id)}`,
    ReportLayoutDetailDtoSchema,
    jsonInit('PUT', SaveReportLayoutBodySchema.parse(body), key),
  );
}

export function activateReportLayout(
  session: Session,
  id: string,
  body: VersionBody,
  key: string,
): Promise<ReportLayoutDto> {
  return call(
    session,
    `${ROOT}/report-layouts/${seg(id)}/activate`,
    ReportLayoutDtoSchema,
    jsonInit('POST', VersionBodySchema.parse(body), key),
  );
}
