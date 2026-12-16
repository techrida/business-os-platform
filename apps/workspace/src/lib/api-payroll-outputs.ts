import 'server-only';

import {
  PayrollReportDtoSchema,
  PayrollRunOutputsDtoSchema,
  PayoutBatchDetailDtoSchema,
  type CreatePayrollPayoutBatchBody,
  type LinkSalaryProofBody,
  type PayrollReportDto,
  type PayrollReportKey,
  type PayrollRunOutputsDto,
  type PayoutBatchDetailDto,
  type SalaryProofFileBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const RUNS = '/v1/payroll/runs';
const REPORTS = '/v1/payroll/reports';

const UploadStartSchema = z.object({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string(),
});

export function getRunOutputs(session: Session, runId: string): Promise<PayrollRunOutputsDto> {
  return call(session, `${RUNS}/${seg(runId)}/outputs`, PayrollRunOutputsDtoSchema);
}

export function createPayrollPayoutBatch(
  session: Session,
  runId: string,
  body: CreatePayrollPayoutBatchBody,
  key: string,
): Promise<PayoutBatchDetailDto> {
  return call(
    session,
    `${RUNS}/${seg(runId)}/payout-batch`,
    PayoutBatchDetailDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function createSalaryProofFile(
  session: Session,
  runId: string,
  body: SalaryProofFileBody,
): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
  return call(session, `${RUNS}/${seg(runId)}/payout-proof-files`, UploadStartSchema, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function linkSalaryProof(
  session: Session,
  runId: string,
  body: LinkSalaryProofBody,
  key: string,
): Promise<PayrollRunOutputsDto> {
  return call(
    session,
    `${RUNS}/${seg(runId)}/payout-proofs`,
    PayrollRunOutputsDtoSchema,
    jsonInit('POST', body, key),
  );
}

export function getPayrollReport(
  session: Session,
  key: PayrollReportKey,
  query: { runId?: string; fiscalPeriodId?: string; export?: '1' },
): Promise<PayrollReportDto> {
  const params = new URLSearchParams();
  if (query.runId !== undefined) params.set('runId', query.runId);
  if (query.fiscalPeriodId !== undefined) params.set('fiscalPeriodId', query.fiscalPeriodId);
  if (query.export !== undefined) params.set('export', query.export);
  const search = params.toString();
  return call(
    session,
    `${REPORTS}/${seg(key)}${search === '' ? '' : `?${search}`}`,
    PayrollReportDtoSchema,
  );
}
