// Identity numbers of an employee (P7 unit H02; AC-6): sealed with the field cipher, the row id as AAD, shown as their
// last four. A reveal is audited. The value is never returned except by reveal, and never logged.
import { randomUUID } from 'node:crypto';

import type {
  EmployeeIdentifierDto,
  EmployeeIdentifierKind,
  RevealedValueDto,
  SetEmployeeIdentifierBody,
} from '@bos/contracts';
import { employeeIdentifiers, scoped } from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { EmployeesCaller } from './employees.caller';
import { employeeIdentifierAad, employeeResource, identifierLast4 } from './employees.rules';
import { EmployeesService } from './employees.service';

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });

@Injectable()
export class EmployeeIdentifiersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly cipher: FieldCipher,
    private readonly audit: AuditService,
    private readonly employees: EmployeesService,
  ) {}

  /** Seals the value under the identifier row's id (a new row gets its id before the insert). */
  set(
    employeeId: string,
    kind: EmployeeIdentifierKind,
    body: SetEmployeeIdentifierBody,
  ): Promise<EmployeeIdentifierDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.employees.findRow(tx, scope, employeeId, true);
      if (row === null) throw employeeNotFound();
      const { value, last4 } = identifierLast4(body.value);
      const [existing] = await this.identifierQuery(tx, scope, employeeId, kind).for('update');

      if (existing === undefined) {
        const id = randomUUID();
        const [inserted] = await tx
          .insert(employeeIdentifiers)
          .values({
            id,
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            employeeId,
            kind,
            valueEnc: this.cipher.encrypt(value, employeeIdentifierAad(id)),
            last4,
            updatedBy: actor.id,
          })
          .returning({ updatedAt: employeeIdentifiers.updatedAt });
        return { kind, last4, purged: false, updatedAt: inserted!.updatedAt.toISOString() };
      }

      const updated = await updateVersioned(
        tx,
        employeeIdentifiers,
        existing.id,
        existing.version,
        {
          valueEnc: this.cipher.encrypt(value, employeeIdentifierAad(existing.id)),
          last4,
          purgedAt: null,
          updatedBy: actor.id,
          updatedAt: new Date(),
        },
      );
      return { kind, last4, purged: false, updatedAt: updated.updatedAt.toISOString() };
    });
  }

  /** The open value, for a caller whose identifier grant reaches the record; one audit event per reveal. */
  reveal(employeeId: string, kind: EmployeeIdentifierKind): Promise<RevealedValueDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.employees.findRow(tx, scope, employeeId, false);
      if (row === null) throw employeeNotFound();
      if (!can(principal, 'employee.identifier.read', employeeResource(row)).allowed)
        throw employeeNotFound();
      const [ident] = await this.identifierQuery(tx, scope, employeeId, kind);
      if (ident === undefined || ident.valueEnc === null)
        throw new NotFoundException({ code: 'not_found', message: 'Identity number not found' });
      const value = this.cipher.decrypt(ident.valueEnc, employeeIdentifierAad(ident.id));
      await this.audit.record(tx, {
        action: 'employee.identifier.revealed',
        entityType: 'employee_identifiers',
        entityId: ident.id,
        meta: { kind },
      });
      return { value };
    });
  }

  /** The identifier of (employee, kind) in the entity. */
  private identifierQuery(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    kind: EmployeeIdentifierKind,
  ) {
    const t = employeeIdentifiers;
    return tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, and(eq(t.employeeId, employeeId), eq(t.kind, kind))));
  }
}
