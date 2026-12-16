// GET /v1/audit and the People deny filter (P7, H01; P7-PLAN 5e, RESOLUTIONS-R3 R-13): the real AuditController
// answers a page holding People, payroll, approval and other rows. A reader with the audit read permission and
// nothing else gets no People or payroll row; approval rows follow their request's document type. Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.people-redaction.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  PERMISSIONS,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import { AuditController } from './audit.controller';
import type { AuditService } from './audit.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

let principal: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => caller,
  currentPrincipal: () => principal,
}));

function staff(granted: Permission[]): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
  };
}

let seq = 0;
function event(entityType: string, after: unknown): AuditEventDto {
  seq += 1;
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: caller.tenantId,
    organizationId: caller.organizationId,
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: `${entityType}.insert`,
    entityType,
    entityId: id(100 + seq),
    before: null,
    after,
    meta: null,
    canonical: { before: null, after: JSON.stringify(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const R3 = '33333333-3333-4333-8333-333333333333';

function page(): AuditEventDto[] {
  seq = 0;
  return [
    event('employees', { id: id(60), legal_name: 'Rich Moneyworth' }),
    event('leave_requests', { employee_id: id(60), reason: 'medical' }),
    event('approval_requests', { document_type: 'leave_request' }),
    event('payslips', { net_pay: '50000' }),
    event('quotation_lines', { unit_cost: '10' }),
    event('approval_actions', { request_id: R1, comment: 'medical' }),
    event('approval_steps', { request_id: R2 }),
    event('approval_actions', { request_id: R3 }),
  ];
}

const listWithApprovalTypes = vi.fn();
const fakeAudit = { listWithApprovalTypes, verifyChain: vi.fn() };
let controller: AuditController;

beforeEach(() => {
  vi.resetAllMocks();
  listWithApprovalTypes.mockImplementation(() =>
    Promise.resolve({
      items: page(),
      approvalTypes: new Map([
        [R1, 'leave_request'],
        [R2, 'quotation'],
      ]),
    }),
  );
  controller = new AuditController(fakeAudit as unknown as AuditService, {} as never);
});

const typesOf = (items: AuditEventDto[]) => items.map((e) => e.entityType);

describe('GET /v1/audit People rows (P7, H01)', () => {
  it('an audit-only reader gets no People or payroll row from GET v1/audit', async () => {
    principal = staff(['audit.read']);
    const { items } = await controller.list({});
    expect(typesOf(items)).toEqual(['quotation_lines', 'approval_steps']);
    expect(listWithApprovalTypes).toHaveBeenCalledTimes(1);
    expect(listWithApprovalTypes).toHaveBeenCalledWith(caller, { limit: 50 });
  });

  it('a holder of leave.sensitive.read at all gets the leave rows', async () => {
    principal = staff(['audit.read', 'leave.sensitive.read']);
    const { items } = await controller.list({});
    expect(typesOf(items)).toEqual([
      'leave_requests',
      'approval_requests',
      'quotation_lines',
      'approval_actions',
      'approval_steps',
    ]);
    expect(items.find((e) => e.entityType === 'approval_actions')?.after).toEqual({
      request_id: R1,
      comment: 'medical',
    });
    expect(listWithApprovalTypes).toHaveBeenCalledTimes(1);
  });

  it('the Founder gets People rows and payroll rows', async () => {
    principal = staff([...PERMISSIONS]);
    const { items } = await controller.list({});
    expect(typesOf(items)).toEqual([
      'employees',
      'leave_requests',
      'approval_requests',
      'payslips',
      'quotation_lines',
      'approval_actions',
      'approval_steps',
    ]);
  });
});
