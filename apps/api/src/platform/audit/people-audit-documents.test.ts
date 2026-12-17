// Integration test for the linked-document audit classifier (P7 unit H07): real Postgres through the app role, with
// actual `documents`, `document_versions`, `employee_documents` and `employees` rows, and audit images shaped the
// way the row trigger writes them. It proves the employee-file privacy, the preserved non-People controls, the
// fail-closed malformed/foreign/mixed cases, and that the helper queries only inside the supplied tenant scope.
// Needs Docker. Run with:
// pnpm --filter @bos/api exec vitest run src/platform/audit/people-audit-documents.test.ts
import { randomUUID } from 'node:crypto';

import type { AuditEventDto, Permission, Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import type { Db, DbTransaction } from '../db/db.module';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import { visibleAuditEvents } from './audit-visibility';
import {
  documentAuditEventVisible,
  isDocumentAuditEvent,
  loadDocumentAuditVisibility,
  NO_DOCUMENT_AUDIT_VISIBILITY,
} from './people-audit-documents';
import {
  NO_APPROVAL_DOCUMENT_TYPES,
  NO_PEOPLE_AUDIT_REACH,
  peopleEventsVisibleTo,
} from './people-redaction';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let tenantA: TenantWithEntity;
let tenantB: TenantWithEntity;
let scopeA: TxScope;
let scopeB: TxScope;
let userA: string;
let userB: string;

interface EmployeeDocumentFixture {
  employeeId: string;
  employeeDocumentId: string;
  ownerId: string;
  documentId: string;
  versionId: string;
  typeId: string;
}

interface DocumentFixture {
  ownerId: string;
  documentId: string;
  versionId: string;
}

const scopeOf = (tenant: TenantWithEntity): TxScope => ({
  tenantId: tenant.tenantId,
  organizationId: tenant.organizationId,
});

async function insertDocumentType(tx: DbTransaction, scope: TxScope): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO app.employee_document_types
      (id, tenant_id, organization_id, name)
    VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`Type ${id}`})`);
  return id;
}

async function insertEmployee(
  tx: DbTransaction,
  scope: TxScope,
  userId: string | null,
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO app.employees
      (id, tenant_id, organization_id, employee_no, user_id, legal_name, status)
    VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${`E-${id}`}, ${userId}, ${`Employee ${id}`}, 'active')`);
  return id;
}

/** A kernel document row; the audit trigger image of it names the owner pair. */
async function insertKernelDocument(
  tx: DbTransaction,
  scope: TxScope,
  ownerType: string,
  ownerId: string,
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO app.documents
      (id, tenant_id, organization_id, owner_type, owner_id)
    VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${ownerType}, ${ownerId})`);
  return id;
}

/** A clean version of a kernel document; its trigger image also carries the file name. */
async function insertVersion(
  tx: DbTransaction,
  scope: TxScope,
  documentId: string,
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO app.document_versions
      (id, tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
       storage_key, status)
    VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1,
            ${`medical-${id}.pdf`}, 'application/pdf', 128, ${`${scope.tenantId}/${id}`}, 'clean')`);
  return id;
}

async function insertEmployeeDocument(
  tx: DbTransaction,
  scope: TxScope,
  employeeId: string,
  documentId: string,
  typeId: string,
  addedBy: string,
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`INSERT INTO app.employee_documents
      (id, tenant_id, organization_id, employee_id, document_id, doc_type_id, visibility, status,
       added_by)
    VALUES (${id}, ${scope.tenantId}, ${scope.organizationId}, ${employeeId}, ${documentId},
            ${typeId}, 'hr_only', 'active', ${addedBy})`);
  return id;
}

async function employeeDocumentFixture(
  scope: TxScope,
  userId: string | null,
  addedBy: string,
): Promise<EmployeeDocumentFixture> {
  let ids: EmployeeDocumentFixture | undefined;
  await withTx(db, scope, systemActor('h07-audit-documents-test'), async (tx) => {
    const typeId = await insertDocumentType(tx, scope);
    const employeeId = await insertEmployee(tx, scope, userId);
    // documents.owner_id names the employee_documents row that the insert below creates; no FK ties that pair.
    const documentId = await insertKernelDocument(tx, scope, 'employee_document', randomUUID());
    const employeeDocumentId = await insertEmployeeDocument(
      tx,
      scope,
      employeeId,
      documentId,
      typeId,
      addedBy,
    );
    await tx.execute(
      sql`UPDATE app.documents SET owner_id = ${employeeDocumentId} WHERE id = ${documentId}`,
    );
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    ids = {
      employeeId,
      employeeDocumentId,
      ownerId: employeeDocumentId,
      documentId,
      versionId,
      typeId,
    };
  });
  return ids!;
}

async function documentFixture(scope: TxScope, ownerType: string): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  await withTx(db, scope, systemActor('h07-audit-documents-test'), async (tx) => {
    const ownerId = randomUUID();
    const documentId = await insertKernelDocument(tx, scope, ownerType, ownerId);
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    ids = { ownerId, documentId, versionId };
  });
  return ids!;
}

/** A real check-in photo link so audit visibility is bound to the scoped check-in row and its document. */
async function checkinPhotoFixture(scope: TxScope): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  await withTx(db, scope, systemActor('h18-audit-documents-test'), async (tx) => {
    const employeeId = await insertEmployee(tx, scope, null);
    const consentId = randomUUID();
    await tx.execute(sql`INSERT INTO app.attendance_consents
        (id, tenant_id, organization_id, employee_id, consent_version, text_sha256)
      VALUES (${consentId}, ${scope.tenantId}, ${scope.organizationId}, ${employeeId}, 1, ${'a'.repeat(64)})`);
    const checkinId = randomUUID();
    await tx.execute(sql`INSERT INTO app.attendance_checkins
        (id, tenant_id, organization_id, employee_id, direction, work_date, location_status,
         photo_status, work_mode, consent_id)
      VALUES (${checkinId}, ${scope.tenantId}, ${scope.organizationId}, ${employeeId}, 'in',
              '2026-12-14', 'not_collected', 'pending', 'office', ${consentId})`);
    const documentId = await insertKernelDocument(tx, scope, 'attendance_checkin', checkinId);
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    await tx.execute(
      sql`UPDATE app.attendance_checkins SET photo_document_id = ${documentId} WHERE id = ${checkinId}`,
    );
    ids = { ownerId: checkinId, documentId, versionId };
  });
  return ids!;
}

/** A correctly typed check-in owner whose document is not attached to the check-in row. */
async function unattachedCheckinPhotoFixture(
  scope: TxScope,
  checkinId: string,
): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  await withTx(db, scope, systemActor('h18-audit-documents-test'), async (tx) => {
    const documentId = await insertKernelDocument(tx, scope, 'attendance_checkin', checkinId);
    const versionId = await insertVersion(tx, scope, documentId);
    ids = { ownerId: checkinId, documentId, versionId };
  });
  return ids!;
}

async function leaveRequestDocumentFixture(
  scope: TxScope,
  filedBy: string,
): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  const leaveOwnerUserId = (await createStaffUser(appPool, { ...tenantA, roleKeys: [] })).userId;
  await withTx(db, scope, systemActor('h12-audit-test'), async (tx) => {
    const employeeId = await insertEmployee(tx, scope, leaveOwnerUserId);
    const typeId = randomUUID();
    await tx.execute(sql`INSERT INTO app.leave_types
      (id, tenant_id, organization_id, key, name, paid, status)
      VALUES (${typeId}, ${scope.tenantId}, ${scope.organizationId}, 'annual', 'Annual leave', true, 'active')`);
    const requestId = randomUUID();
    await tx.execute(sql`INSERT INTO app.leave_requests
      (id, tenant_id, organization_id, number, employee_id, leave_type_id, start_date, end_date,
       days_counted, filed_by, reason)
      VALUES (${requestId}, ${scope.tenantId}, ${scope.organizationId}, ${`LV-${requestId}`},
              ${employeeId}, ${typeId}, '2026-12-14', '2026-12-15', 2, ${filedBy}, 'sensitive reason')`);
    const documentId = await insertKernelDocument(tx, scope, 'leave_request', requestId);
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    ids = { ownerId: requestId, documentId, versionId };
  });
  return ids!;
}

/** A real expense claim and its kernel receipt, so audit visibility follows the actual scoped claim owner. */
async function expenseDocumentFixture(
  scope: TxScope,
  employeeUserId: string,
  filedBy: string,
): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  await withTx(db, scope, systemActor('h07-audit-documents-test'), async (tx) => {
    const employeeId = await insertEmployee(tx, scope, employeeUserId);
    const costCenterId = randomUUID();
    await tx.execute(sql`INSERT INTO app.cost_centers
        (id, tenant_id, organization_id, code, name)
      VALUES (${costCenterId}, ${scope.tenantId}, ${scope.organizationId}, ${`CC-${costCenterId}`}, 'Audit fixture')`);
    const claimId = randomUUID();
    await tx.execute(sql`INSERT INTO app.expense_claims
        (id, tenant_id, organization_id, number, employee_id, purpose, cost_center_id, filed_by)
      VALUES (${claimId}, ${scope.tenantId}, ${scope.organizationId}, ${`EC-${claimId}`}, ${employeeId}, 'Audit fixture', ${costCenterId}, ${filedBy})`);
    const documentId = await insertKernelDocument(tx, scope, 'expense_claim', claimId);
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    ids = { ownerId: claimId, documentId, versionId };
  });
  return ids!;
}

/** A real travel advance and its kernel file, so audit visibility follows the owner employee. */
async function travelAdvanceDocumentFixture(
  scope: TxScope,
  employeeUserId: string,
  filedBy: string,
): Promise<DocumentFixture> {
  let ids: DocumentFixture | undefined;
  await withTx(db, scope, systemActor('h16-audit-documents-test'), async (tx) => {
    const employeeId = await insertEmployee(tx, scope, employeeUserId);
    const costCenterId = randomUUID();
    await tx.execute(sql`INSERT INTO app.cost_centers
        (id, tenant_id, organization_id, code, name)
      VALUES (${costCenterId}, ${scope.tenantId}, ${scope.organizationId}, ${`CC-${costCenterId}`}, 'Audit fixture')`);
    const advanceId = randomUUID();
    await tx.execute(sql`INSERT INTO app.travel_advances
        (id, tenant_id, organization_id, number, employee_id, purpose, destination, trip_start, trip_end,
         currency, amount, fx_rate, fx_rate_date, fx_rate_source, amount_npr, cost_center_id, filed_by)
      VALUES (${advanceId}, ${scope.tenantId}, ${scope.organizationId}, ${`ADV-${advanceId}`}, ${employeeId},
        'Audit fixture', 'Pokhara', '2026-12-14', '2026-12-16', 'NPR', '100.00', '1', '2026-12-14',
        'NPR', '100.00', ${costCenterId}, ${filedBy})`);
    const documentId = await insertKernelDocument(tx, scope, 'travel_advance', advanceId);
    const versionId = await insertVersion(tx, scope, documentId);
    await tx.execute(
      sql`UPDATE app.documents SET current_version_id = ${versionId} WHERE id = ${documentId}`,
    );
    ids = { ownerId: advanceId, documentId, versionId };
  });
  return ids!;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  db = drizzle({ client: appPool });

  tenantA = await createTenantWithEntity(appPool);
  tenantB = await createTenantWithEntity(appPool);
  scopeA = scopeOf(tenantA);
  scopeB = scopeOf(tenantB);
  userA = (await createStaffUser(appPool, { ...tenantA, roleKeys: [] })).userId;
  userB = (await createStaffUser(appPool, { ...tenantB, roleKeys: [] })).userId;
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

// Fixtures are created in this file's own tests, not in a shared world, because each case needs a different owner.

function principal(over: Partial<Principal> = {}): Principal {
  return {
    userId: userA,
    zitadelUserId: 'z-h07-audit',
    tenantId: scopeA.tenantId,
    organizationId: scopeA.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: tenantA.idpOrgId,
    roles: ['hr'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(),
    ...over,
  };
}

function withGrants(entries: [Permission, Scope][], over: Partial<Principal> = {}): Principal {
  return principal({ grants: new Map<Permission, Scope>(entries), ...over });
}

const restricted = (over: Partial<Principal> = {}) =>
  withGrants([['employee.document.restricted.read', 'all']], over);
const auditOnly = () => withGrants([['audit.read', 'all']]);

let seq = 0;
interface EventOptions {
  entityId: string;
  tenantId?: string;
  organizationId?: string;
  before?: unknown;
  after?: unknown;
  meta?: unknown;
}
function event(entityType: string, options: EventOptions): AuditEventDto {
  seq += 1;
  return {
    id: String(seq),
    tenantId: options.tenantId ?? scopeA.tenantId,
    organizationId: options.organizationId ?? scopeA.organizationId,
    chainMonth: '2026-12-01',
    seq,
    occurredAt: '2026-12-12T10:00:00.000000Z',
    actorKind: 'system',
    actorId: 'system:h07-audit-documents-test',
    action: `${entityType}.test`,
    entityType,
    entityId: options.entityId,
    before: options.before ?? null,
    after: options.after ?? null,
    meta: options.meta ?? null,
    canonical: { before: null, after: null, meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-h07-audit',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  };
}

function documentImage(
  scope: TxScope,
  documentId: string,
  ownerType: string,
  ownerId: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: documentId,
    tenant_id: scope.tenantId,
    organization_id: scope.organizationId,
    owner_type: ownerType,
    owner_id: ownerId,
    ...over,
  };
}

function versionImage(
  scope: TxScope,
  versionId: string,
  documentId: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: versionId,
    tenant_id: scope.tenantId,
    organization_id: scope.organizationId,
    document_id: documentId,
    filename: 'secret-medical.pdf',
    status: 'clean',
    ...over,
  };
}

async function visibilityFor(
  p: Principal | undefined,
  events: AuditEventDto[],
  scope: TxScope = scopeA,
) {
  return withTx(
    db,
    scope,
    systemActor('h07-audit-documents-test'),
    (tx) => loadDocumentAuditVisibility(tx, scope, p, events),
    READ_ONLY,
  );
}

describe('isDocumentAuditEvent and documentAuditEventVisible', () => {
  it('recognizes the four linked families and leaves other events unchanged', () => {
    for (const entityType of ['documents', 'document_versions', 'document', 'document_version']) {
      expect(isDocumentAuditEvent({ entityType })).toBe(true);
    }
    for (const entityType of ['employees', 'employee_documents', 'quotation_lines']) {
      expect(isDocumentAuditEvent({ entityType })).toBe(false);
    }
  });

  it('withholds a candidate with no answer and passes a non-candidate through', () => {
    const visibility = new Map<string, boolean>([
      ['1', true],
      ['2', false],
    ]);
    expect(documentAuditEventVisible({ id: '1', entityType: 'documents' }, visibility)).toBe(true);
    expect(documentAuditEventVisible({ id: '2', entityType: 'documents' }, visibility)).toBe(false);
    expect(documentAuditEventVisible({ id: '3', entityType: 'documents' }, visibility)).toBe(false);
    expect(documentAuditEventVisible({ id: '1', entityType: 'quotation_lines' }, visibility)).toBe(
      true,
    );
    expect(NO_DOCUMENT_AUDIT_VISIBILITY.size).toBe(0);
  });
});

describe('employee-document metadata', () => {
  it('shows the document and version events only to the restricted read at all', async () => {
    const fixture = await employeeDocumentFixture(scopeA, null, userA);
    const docEvent = event('documents', {
      entityId: fixture.documentId,
      after: documentImage(scopeA, fixture.documentId, 'employee_document', fixture.ownerId),
    });
    const rowEvent = event('documents', {
      entityId: fixture.documentId,
      before: documentImage(scopeA, fixture.documentId, 'employee_document', fixture.ownerId),
      after: documentImage(scopeA, fixture.documentId, 'employee_document', fixture.ownerId, {
        updated_at: '2026-12-12T00:00:00Z',
      }),
    });
    const versionEvent = event('document_versions', {
      entityId: fixture.versionId,
      after: versionImage(scopeA, fixture.versionId, fixture.documentId),
    });
    const serviceVersionEvent = event('document_version', {
      entityId: fixture.versionId,
      meta: { result: 'clean', engine: 'clamd', sha256: 'ab'.repeat(32) },
    });
    const serviceDocumentEvent = event('document', {
      entityId: fixture.documentId,
      meta: { ownerType: 'employee_document', ownerId: fixture.ownerId },
    });

    const events = [docEvent, rowEvent, versionEvent, serviceVersionEvent, serviceDocumentEvent];
    const hr = await visibilityFor(restricted(), events);
    for (const e of events) expect(hr.get(e.id)).toBe(true);

    const plain = await visibilityFor(auditOnly(), events);
    for (const e of events) expect(plain.get(e.id)).toBe(false);
  });

  it('never lets read, write, own or team reach stand in for the restricted read', async () => {
    const fixture = await employeeDocumentFixture(scopeA, userA, userA);
    const e = event('documents', {
      entityId: fixture.documentId,
      after: documentImage(scopeA, fixture.documentId, 'employee_document', fixture.ownerId),
    });

    const generic = withGrants([
      ['employee.document.read', 'all'],
      ['employee.document.write', 'all'],
      ['documents.read', 'all'],
      ['audit.read', 'all'],
    ]);
    expect((await visibilityFor(generic, [e])).get(e.id)).toBe(false);

    // The employee's login is this principal, so an `own` restricted grant reaches the record in `can()`.
    const own = withGrants([['employee.document.restricted.read', 'own']]);
    expect((await visibilityFor(own, [e])).get(e.id)).toBe(false);
  });

  it('requires the principal to be active staff for this exact tenant and entity', async () => {
    const fixture = await employeeDocumentFixture(scopeA, null, userA);
    const e = event('documents', {
      entityId: fixture.documentId,
      after: documentImage(scopeA, fixture.documentId, 'employee_document', fixture.ownerId),
    });

    expect((await visibilityFor(undefined, [e])).get(e.id)).toBe(false);
    expect(
      (await visibilityFor(withGrants([['audit.read', 'all']], { status: 'inactive' }), [e])).get(
        e.id,
      ),
    ).toBe(false);
    expect(
      (
        await visibilityFor(
          restricted({ orgKind: 'customer', partyId: randomUUID(), roles: ['customer_admin'] }),
          [e],
        )
      ).get(e.id),
    ).toBe(false);
    expect(
      (await visibilityFor(restricted({ organizationId: scopeB.organizationId }), [e])).get(e.id),
    ).toBe(false);
    expect((await visibilityFor(restricted({ tenantId: scopeB.tenantId }), [e])).get(e.id)).toBe(
      false,
    );
  });
});

describe('the preserved non-People owners', () => {
  it('shows test_memo and quotation_version events after their kernel rows resolve', async () => {
    const memo = await documentFixture(scopeA, 'test_memo');
    const quote = await documentFixture(scopeA, 'quotation_version');
    const events = [
      event('documents', {
        entityId: memo.documentId,
        after: documentImage(scopeA, memo.documentId, 'test_memo', memo.ownerId),
      }),
      event('document_versions', {
        entityId: quote.versionId,
        after: versionImage(scopeA, quote.versionId, quote.documentId),
      }),
      event('document', {
        entityId: memo.documentId,
        meta: { ownerType: 'test_memo', ownerId: memo.ownerId },
      }),
      event('document_version', {
        entityId: quote.versionId,
        meta: { filename: 'quote.pdf', signature: 'none' },
      }),
    ];
    const plain = await visibilityFor(auditOnly(), events);
    for (const e of events) expect(plain.get(e.id)).toBe(true);
  });

  it('fails closed for an unknown owner type and a recognized People owner with no rule', async () => {
    const unknown = await documentFixture(scopeA, 'mystery_owner');
    const expense = await documentFixture(scopeA, 'expense_claim');
    const events = [
      event('documents', {
        entityId: unknown.documentId,
        after: documentImage(scopeA, unknown.documentId, 'mystery_owner', unknown.ownerId),
      }),
      event('documents', {
        entityId: expense.documentId,
        after: documentImage(scopeA, expense.documentId, 'expense_claim', expense.ownerId),
      }),
      event('document_version', { entityId: expense.versionId, meta: { filename: 'receipt.pdf' } }),
    ];
    const hr = await visibilityFor(restricted(), events);
    for (const e of events) expect(hr.get(e.id)).toBe(false);
  });
});

describe('scoped expense receipt audit visibility', () => {
  it('requires audit.read and expense.read on the actual claim, with no documents.read fallback', async () => {
    const claimUser = (await createStaffUser(appPool, { ...tenantA, roleKeys: [] })).userId;
    const claim = await expenseDocumentFixture(scopeA, claimUser, claimUser);
    const events = [
      event('documents', {
        entityId: claim.documentId,
        after: documentImage(scopeA, claim.documentId, 'expense_claim', claim.ownerId),
      }),
      event('document_version', { entityId: claim.versionId, meta: { filename: 'receipt.pdf' } }),
    ];

    const authorized = withGrants(
      [
        ['audit.read', 'all'],
        ['expense.read', 'own'],
      ],
      { userId: claimUser },
    );
    const authorizedVisibility = await visibilityFor(authorized, events);
    for (const e of events) expect(authorizedVisibility.get(e.id)).toBe(true);

    const noExpenseRead = withGrants([
      ['audit.read', 'all'],
      ['documents.read', 'all'],
    ]);
    const noExpenseVisibility = await visibilityFor(noExpenseRead, events);
    for (const e of events) expect(noExpenseVisibility.get(e.id)).toBe(false);

    const noAuditRead = withGrants([['expense.read', 'all']]);
    const noAuditVisibility = await visibilityFor(noAuditRead, events);
    for (const e of events) expect(noAuditVisibility.get(e.id)).toBe(false);

    const otherOwner = withGrants(
      [
        ['audit.read', 'all'],
        ['expense.read', 'own'],
      ],
      { userId: userB },
    );
    const otherOwnerVisibility = await visibilityFor(otherOwner, events);
    for (const e of events) expect(otherOwnerVisibility.get(e.id)).toBe(false);
  });
});

describe('scoped travel advance document audit visibility', () => {
  it('requires audit.read and expense.read on the advance employee', async () => {
    const advanceUser = (await createStaffUser(appPool, { ...tenantA, roleKeys: [] })).userId;
    const advance = await travelAdvanceDocumentFixture(scopeA, advanceUser, advanceUser);
    const events = [
      event('documents', {
        entityId: advance.documentId,
        after: documentImage(scopeA, advance.documentId, 'travel_advance', advance.ownerId),
      }),
      event('document_version', { entityId: advance.versionId, meta: { filename: 'advance.pdf' } }),
    ];

    const authorized = withGrants(
      [
        ['audit.read', 'all'],
        ['expense.read', 'own'],
      ],
      { userId: advanceUser },
    );
    const allowed = await visibilityFor(authorized, events);
    for (const e of events) expect(allowed.get(e.id)).toBe(true);

    const documentsOnly = withGrants([
      ['audit.read', 'all'],
      ['documents.read', 'all'],
    ]);
    const denied = await visibilityFor(documentsOnly, events);
    for (const e of events) expect(denied.get(e.id)).toBe(false);
  });
});

describe('H18 check-in photo audit visibility', () => {
  it('A1 shows check-in file events only to location readers at all', async () => {
    const selfie = await checkinPhotoFixture(scopeA);
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const memo = await documentFixture(scopeA, 'test_memo');
    const selfieEvents = [
      event('documents', {
        entityId: selfie.documentId,
        after: documentImage(scopeA, selfie.documentId, 'attendance_checkin', selfie.ownerId),
      }),
      event('document_versions', {
        entityId: selfie.versionId,
        after: versionImage(scopeA, selfie.versionId, selfie.documentId),
      }),
      event('document', {
        entityId: selfie.documentId,
        meta: { ownerType: 'attendance_checkin', ownerId: selfie.ownerId },
      }),
      event('document_version', {
        entityId: selfie.versionId,
        meta: { filename: 'selfie.jpg', ownerType: 'attendance_checkin', ownerId: selfie.ownerId },
      }),
    ];
    const employeeEvent = event('documents', {
      entityId: employee.documentId,
      after: documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
    });
    const memoEvent = event('documents', {
      entityId: memo.documentId,
      after: documentImage(scopeA, memo.documentId, 'test_memo', memo.ownerId),
    });
    const items = [...selfieEvents, employeeEvent, memoEvent];

    const visibleTo = async (p: Principal) => {
      const documentVisibility = await visibilityFor(p, items);
      return {
        documentVisibility,
        events: peopleEventsVisibleTo(
          p,
          items,
          NO_APPROVAL_DOCUMENT_TYPES,
          NO_PEOPLE_AUDIT_REACH,
          documentVisibility,
        ),
      };
    };

    const locationAll = await visibleTo(withGrants([['attendance.location.read', 'all']]));
    for (const e of selfieEvents) expect(locationAll.documentVisibility.get(e.id)).toBe(true);
    expect(locationAll.documentVisibility.get(employeeEvent.id)).toBe(false);
    expect(locationAll.events).toEqual([...selfieEvents, memoEvent]);

    const locationOwn = await visibleTo(withGrants([['attendance.location.read', 'own']]));
    for (const e of selfieEvents) expect(locationOwn.documentVisibility.get(e.id)).toBe(false);
    expect(locationOwn.events).toEqual([memoEvent]);

    const employeeReader = await visibleTo(restricted());
    for (const e of selfieEvents) expect(employeeReader.documentVisibility.get(e.id)).toBe(false);
    expect(employeeReader.documentVisibility.get(employeeEvent.id)).toBe(true);
    expect(employeeReader.events).toEqual([employeeEvent, memoEvent]);
  });

  it('withholds a check-in owner document until the check-in points back to it', async () => {
    const attached = await checkinPhotoFixture(scopeA);
    const unattached = await unattachedCheckinPhotoFixture(scopeA, attached.ownerId);
    const items = [
      event('documents', {
        entityId: unattached.documentId,
        after: documentImage(
          scopeA,
          unattached.documentId,
          'attendance_checkin',
          unattached.ownerId,
        ),
      }),
      event('document_versions', {
        entityId: unattached.versionId,
        after: versionImage(scopeA, unattached.versionId, unattached.documentId),
      }),
    ];
    const visibility = await visibilityFor(
      withGrants([['attendance.location.read', 'all']]),
      items,
    );
    for (const item of items) expect(visibility.get(item.id)).toBe(false);
  });
});

describe('H18 foreign-tenant check-in photo audit isolation', () => {
  it('denies another tenant’s check-in photo even to a location reader at all', async () => {
    const foreign = await checkinPhotoFixture(scopeB);
    const foreignEvent = event('documents', {
      entityId: foreign.documentId,
      tenantId: scopeB.tenantId,
      organizationId: scopeB.organizationId,
      after: documentImage(scopeB, foreign.documentId, 'attendance_checkin', foreign.ownerId),
    });
    const foreignRowClaimedInScopeA = event('documents', {
      entityId: foreign.documentId,
      after: documentImage(scopeA, foreign.documentId, 'attendance_checkin', foreign.ownerId),
    });
    const visibility = await visibilityFor(withGrants([['attendance.location.read', 'all']]), [
      foreignEvent,
      foreignRowClaimedInScopeA,
    ]);

    expect(visibility.get(foreignEvent.id)).toBe(false);
    expect(visibility.get(foreignRowClaimedInScopeA.id)).toBe(false);
  });
});

describe('leave-request evidence audit visibility (P7 H12)', () => {
  it('shows leave evidence events only to leave.sensitive.read at all', async () => {
    const fixture = await leaveRequestDocumentFixture(scopeA, userA);
    const e = event('documents', {
      entityId: fixture.documentId,
      after: documentImage(scopeA, fixture.documentId, 'leave_request', fixture.ownerId),
    });
    const broad = withGrants([['leave.sensitive.read', 'all']]);
    const own = withGrants([['leave.sensitive.read', 'own']]);
    const documentReader = withGrants([['documents.read', 'all']]);
    expect((await visibilityFor(broad, [e])).get(e.id)).toBe(true);
    expect((await visibilityFor(own, [e])).get(e.id)).toBe(false);
    expect((await visibilityFor(documentReader, [e])).get(e.id)).toBe(false);
  });
});

describe('mixed, malformed, foreign and missing links fail closed', () => {
  it('requires employee_documents.document_id to point back to the audited kernel document', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const other = await documentFixture(scopeA, 'test_memo');
    await withTx(db, scopeA, systemActor('h07-audit-documents-test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.employee_documents SET document_id = ${other.documentId} WHERE id = ${employee.employeeDocumentId}`,
      );
    });

    const events = [
      event('documents', {
        entityId: employee.documentId,
        after: documentImage(
          scopeA,
          employee.documentId,
          'employee_document',
          employee.employeeDocumentId,
        ),
      }),
      event('document_version', {
        entityId: employee.versionId,
        meta: { filename: 'medical.pdf' },
      }),
    ];
    const visibility = await visibilityFor(restricted(), events);
    for (const e of events) expect(visibility.get(e.id)).toBe(false);
  });

  it('evaluates every present before and after image independently', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const memo = await documentFixture(scopeA, 'test_memo');

    const employeeAfterMemo = event('documents', {
      entityId: employee.documentId,
      before: documentImage(scopeA, employee.documentId, 'test_memo', memo.ownerId),
      after: documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
    });
    const memoAfterEmployee = event('documents', {
      entityId: memo.documentId,
      before: documentImage(scopeA, memo.documentId, 'employee_document', employee.ownerId),
      after: documentImage(scopeA, memo.documentId, 'test_memo', memo.ownerId),
    });

    const hr = await visibilityFor(restricted(), [employeeAfterMemo, memoAfterEmployee]);
    expect(hr.get(employeeAfterMemo.id)).toBe(true);
    // The memo's before image names an employee document that does not point at this kernel row.
    expect(hr.get(memoAfterEmployee.id)).toBe(false);
    const plain = await visibilityFor(auditOnly(), [employeeAfterMemo, memoAfterEmployee]);
    expect(plain.get(employeeAfterMemo.id)).toBe(false);
    expect(plain.get(memoAfterEmployee.id)).toBe(false);
  });

  it('denies malformed trigger images and mismatched metadata', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const events = [
      // No owner pair on a documents image.
      event('documents', {
        entityId: employee.documentId,
        after: {
          ...documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
          owner_type: undefined,
        },
      }),
      // Owner id is not a uuid.
      event('documents', {
        entityId: employee.documentId,
        after: documentImage(scopeA, employee.documentId, 'employee_document', 'not-a-uuid'),
      }),
      // Image id does not match the event's entity id.
      event('documents', {
        entityId: employee.documentId,
        after: documentImage(scopeA, randomUUID(), 'employee_document', employee.ownerId),
      }),
      // Image is in another entity.
      event('documents', {
        entityId: employee.documentId,
        after: documentImage(scopeB, employee.documentId, 'employee_document', employee.ownerId),
      }),
      // Version image names a different document.
      event('document_versions', {
        entityId: employee.versionId,
        after: versionImage(scopeA, employee.versionId, employee.documentId, {
          document_id: randomUUID(),
        }),
      }),
      // Service metadata names a different owner than the row.
      event('document', {
        entityId: employee.documentId,
        meta: { ownerType: 'test_memo', ownerId: randomUUID() },
      }),
      // Service metadata names only half an owner pair.
      event('document', {
        entityId: employee.documentId,
        meta: { ownerType: 'employee_document' },
      }),
      // No before/after side at all on a trigger family.
      event('documents', { entityId: employee.documentId }),
    ];
    const hr = await visibilityFor(restricted(), events);
    for (const e of events) expect(hr.get(e.id)).toBe(false);
  });

  it('denies a missing document, version, employee-document row or foreign row', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const foreign = await employeeDocumentFixture(scopeB, userB, userB);
    const events = [
      // No kernel document row for this id.
      event('documents', {
        entityId: randomUUID(),
        after: documentImage(scopeA, randomUUID(), 'test_memo', randomUUID()),
      }),
      // Owner id has no employee_documents row.
      event('documents', {
        entityId: employee.documentId,
        before: documentImage(scopeA, employee.documentId, 'employee_document', randomUUID()),
        after: documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
      }),
      // No version row for this id.
      event('document_version', { entityId: randomUUID(), meta: { filename: 'x.pdf' } }),
      // A row of another tenant addressed from this one.
      event('documents', {
        entityId: foreign.documentId,
        after: documentImage(scopeA, foreign.documentId, 'employee_document', foreign.ownerId),
      }),
      // An event of another tenant.
      event('documents', {
        entityId: foreign.documentId,
        tenantId: scopeB.tenantId,
        organizationId: scopeB.organizationId,
        after: documentImage(scopeB, foreign.documentId, 'employee_document', foreign.ownerId),
      }),
    ];
    const hr = await visibilityFor(restricted(), events);
    for (const e of events) expect(hr.get(e.id)).toBe(false);
  });
});

describe('bounded and complete output', () => {
  it('returns one boolean entry per candidate and nothing for other events', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const memo = await documentFixture(scopeA, 'test_memo');
    const events = [
      event('documents', {
        entityId: employee.documentId,
        after: documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
      }),
      event('documents', {
        entityId: memo.documentId,
        after: documentImage(scopeA, memo.documentId, 'test_memo', memo.ownerId),
      }),
      event('quotation_lines', { entityId: randomUUID(), after: { unit_cost: '10' } }),
    ];
    const visibility = await visibilityFor(restricted(), events);
    expect([...visibility.keys()].sort()).toEqual([events[0]!.id, events[1]!.id].sort());
    for (const value of visibility.values()) expect(typeof value).toBe('boolean');
  });

  it('runs no query for a page without candidates or without a readable principal', async () => {
    const guarded = {
      select: () => {
        throw new Error('queried');
      },
    } as unknown as DbTransaction;
    const none = await loadDocumentAuditVisibility(guarded, scopeA, restricted(), [
      event('quotation_lines', { entityId: randomUUID() }),
    ]);
    expect(none).toBe(NO_DOCUMENT_AUDIT_VISIBILITY);

    const withheld = await loadDocumentAuditVisibility(guarded, scopeA, undefined, [
      event('documents', { entityId: randomUUID() }),
    ]);
    expect([...withheld.values()]).toEqual([false]);
  });

  it('peopleEventsVisibleTo and visibleAuditEvents honor the fifth documentVisibility argument and fail closed without it', async () => {
    const employee = await employeeDocumentFixture(scopeA, null, userA);
    const memo = await documentFixture(scopeA, 'test_memo');
    const empEvent = event('documents', {
      entityId: employee.documentId,
      after: documentImage(scopeA, employee.documentId, 'employee_document', employee.ownerId),
    });
    const memoEvent = event('documents', {
      entityId: memo.documentId,
      after: documentImage(scopeA, memo.documentId, 'test_memo', memo.ownerId),
    });
    const nonDocEvent = event('memo', { entityId: randomUUID() });
    const all = [empEvent, memoEvent, nonDocEvent];

    // Without documentVisibility, all candidate document events fail closed; non-document events pass.
    expect(peopleEventsVisibleTo(restricted(), all)).toEqual([nonDocEvent]);
    expect(visibleAuditEvents(restricted(), all)).toEqual([nonDocEvent]);

    const hrVis = await visibilityFor(restricted(), all);
    expect(
      peopleEventsVisibleTo(
        restricted(),
        all,
        NO_APPROVAL_DOCUMENT_TYPES,
        NO_PEOPLE_AUDIT_REACH,
        hrVis,
      ),
    ).toEqual([empEvent, memoEvent, nonDocEvent]);
    expect(
      visibleAuditEvents(
        restricted(),
        all,
        NO_APPROVAL_DOCUMENT_TYPES,
        NO_PEOPLE_AUDIT_REACH,
        hrVis,
      ),
    ).toEqual([empEvent, memoEvent, nonDocEvent]);

    const plainVis = await visibilityFor(auditOnly(), all);
    expect(
      visibleAuditEvents(
        auditOnly(),
        all,
        NO_APPROVAL_DOCUMENT_TYPES,
        NO_PEOPLE_AUDIT_REACH,
        plainVis,
      ),
    ).toEqual([memoEvent, nonDocEvent]);
  });
});
