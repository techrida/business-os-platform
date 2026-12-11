import { expect, it, vi } from 'vitest';
import type { Response } from 'express';
import { StatementController } from './statement.controller';
import { PortalStatementController } from './portal-statement.controller';
import type { StatementService } from './statement.service';
import type { ReceivablesCaller } from '../receivables.controller';
import type { PortalCaller, PortalTxActor } from '../../portal/portal.caller';
it('refuses a bad period with invalid_period', async () => {
  const service = { staffPdf: vi.fn(), portalPdf: vi.fn() };
  const controller = new StatementController(
    service as unknown as StatementService,
    {} as ReceivablesCaller,
  );
  const response = {} as Response;
  for (const query of [
    { from: '2026-02-01', to: '2026-01-01' },
    { from: '2026-01-01', to: '2026-02-01', customer: 'foreign' },
  ]) {
    await expect(controller.pdf('id', query, response)).rejects.toMatchObject({
      status: 400,
      response: { code: 'invalid_period' },
    });
  }
  const portal = new PortalStatementController(
    service as unknown as StatementService,
    {} as PortalCaller,
    {} as PortalTxActor,
  );
  await expect(portal.pdf({ from: 'bad' }, response)).rejects.toMatchObject({ status: 400 });
  expect(service.staffPdf).not.toHaveBeenCalled();
  expect(service.portalPdf).not.toHaveBeenCalled();
});
