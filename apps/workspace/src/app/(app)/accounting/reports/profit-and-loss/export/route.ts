import { GlStatementExportBodySchema } from '@bos/contracts';

import { exportProfitAndLoss } from '@/lib/api-gl-reports';

import { handlePeriodStatementExport } from '../../_lib/statement-export';

export const dynamic = 'force-dynamic';

export function GET(req: Request): Promise<Response> {
  return handlePeriodStatementExport(req, {
    schema: GlStatementExportBodySchema,
    includeProjectId: true,
    invalidMessage: 'Choose a valid statement period.',
    fetch: exportProfitAndLoss,
    title: 'Profit and loss',
    filenamePrefix: 'profit-and-loss',
  });
}
