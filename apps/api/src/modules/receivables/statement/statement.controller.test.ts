// Unit test of the statement route's thin HTTP layer (P7 C26): a bad period is a 400 before the service runs. The
// service's own rules run on Postgres in statement.service.integration.test.ts.
import 'reflect-metadata';

import { describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';

import type { ReceivablesCaller } from '../receivables.controller';
import { StatementController } from './statement.controller';
import type { StatementService } from './statement.service';

const ID = '3f1c2a52-9a7e-4c41-8f6e-2b1a1d0c9e11';
const scope = { tenantId: '5f1c2a52-9a7e-4c41-8f6e-2b1a1d0c9e11', organizationId: ID };
const actor = { kind: 'user' as const, id: ID, correlationId: 'test' };

function setup() {
  const service = { staffPdf: vi.fn().mockResolvedValue(Buffer.from('%PDF')) };
  const caller = {
    current: () => ({ scope, actor }),
  } as unknown as ReceivablesCaller;
  const res = { setHeader: vi.fn() } as unknown as Response;
  return {
    service,
    res,
    controller: new StatementController(service as unknown as StatementService, caller),
  };
}

describe('GET /v1/receivables/customers/:id/statement.pdf', () => {
  it('refuses a bad period with invalid_period', async () => {
    const { service, res, controller } = setup();
    await expect(
      controller.pdf(ID, { from: '2026-02-01', to: '2026-01-31' }, res),
    ).rejects.toMatchObject({ status: 400, response: { code: 'invalid_period' } });
    expect(service.staffPdf).not.toHaveBeenCalled();
    expect(res.setHeader).not.toHaveBeenCalled();
  });
});
