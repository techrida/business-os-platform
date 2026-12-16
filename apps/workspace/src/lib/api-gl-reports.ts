import 'server-only';

import {
  BalanceSheetExportBodySchema,
  BalanceSheetQuerySchema,
  CashFlowExportBodySchema,
  CreateReportLayoutBodySchema,
  GlStatementExportBodySchema,
  GlStatementQuerySchema,
  ProjectProfitabilityDtoSchema,
  ProjectProfitabilityExportBodySchema,
  ProjectProfitabilityQuerySchema,
  ReportLayoutDetailDtoSchema,
  ReportLayoutDtoSchema,
  ReportLayoutListQuerySchema,
  SaveReportLayoutBodySchema,
  StatementDtoSchema,
  VersionBodySchema,
  type BalanceSheetQuery,
  type BalanceSheetExportBody,
  type CashFlowExportBody,
  type CreateReportLayoutBody,
  type ProjectProfitabilityDto,
  type ProjectProfitabilityExportBody,
  type ProjectProfitabilityQuery,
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

export function getCashFlow(session: Session, query: GlStatementQuery): Promise<StatementDto> {
  return call(
    session,
    listQuery(`${ROOT}/reports/cash-flow`, GlStatementQuerySchema.parse(query)),
    StatementDtoSchema,
  );
}

export function getProjectProfitability(
  session: Session,
  query: ProjectProfitabilityQuery,
): Promise<ProjectProfitabilityDto> {
  return call(
    session,
    listQuery(
      `${ROOT}/reports/project-profitability`,
      ProjectProfitabilityQuerySchema.parse(query),
    ),
    ProjectProfitabilityDtoSchema,
  );
}

export function exportProfitAndLoss(
  session: Session,
  body: GlStatementExportBody,
): Promise<StatementDto> {
  return call(session, `${ROOT}/reports/profit-and-loss/export`, StatementDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(GlStatementExportBodySchema.parse(body)),
  });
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

export function exportCashFlow(session: Session, body: CashFlowExportBody): Promise<StatementDto> {
  return call(session, `${ROOT}/reports/cash-flow/export`, StatementDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(CashFlowExportBodySchema.parse(body)),
  });
}

export function exportProjectProfitability(
  session: Session,
  body: ProjectProfitabilityExportBody,
): Promise<ProjectProfitabilityDto> {
  return call(
    session,
    `${ROOT}/reports/project-profitability/export`,
    ProjectProfitabilityDtoSchema,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ProjectProfitabilityExportBodySchema.parse(body)),
    },
  );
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
