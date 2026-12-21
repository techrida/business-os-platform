import { CashFlowExportBodySchema } from '@bos/contracts';

import { exportCashFlow } from '@/lib/api-gl-reports';

import { handlePeriodStatementExport } from '../../_lib/statement-export';

export const dynamic = 'force-dynamic';

export function GET(req: Request): Promise<Response> {
  return handlePeriodStatementExport(req, {
    schema: CashFlowExportBodySchema,
    invalidMessage: 'Choose a valid cash flow period.',
    fetch: exportCashFlow,
    title: 'Cash flow',
    filenamePrefix: 'cash-flow',
  });
}
