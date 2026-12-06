// The employee-file retention handler (P7 unit H05): the personal columns, identifier numbers and bank account
// numbers of people who left before the cut-off. The clock starts at exit_date. Employee documents of the same class
// are H07's own handler. Name, employee number, work contact, dates, status, exit reason and the position and manager
// history are never changed.
import { employeeBankAccounts, employeeIdentifiers, employees, scoped } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { RetentionHandler } from '../people-retention/retention.ports';

@Injectable()
export class EmployeeFileRetentionHandler implements RetentionHandler {
  readonly key = 'employees.file';
  readonly dataClass = 'employee_file' as const;

  /**
   * Returns the rows changed across employees, identifiers and bank accounts; a second call returns 0. Every person
   * who left before the cut-off is checked on every run, not only those never purged: a value written after an
   * earlier purge (a new identifier, bank account or personal field) is purged by the next run.
   */
  async purge(tx: DbTransaction, scope: TxScope, cutOff: string): Promise<number> {
    const s = scoped(scope);
    const left = and(eq(employees.status, 'exited'), lt(employees.exitDate, cutOff));
    const leftIds = tx.select({ id: employees.id }).from(employees).where(s.where(employees, left));
    const now = new Date();

    const people = await tx
      .update(employees)
      .set({
        gender: null,
        dateOfBirth: null,
        personalEmail: null,
        personalPhone: null,
        currentAddress: null,
        permanentAddress: null,
        emergencyContact: null,
        personalPurgedAt: now,
        version: sql`${employees.version} + 1`,
        updatedAt: now,
      })
      .where(
        s.where(
          employees,
          and(
            left,
            or(
              isNull(employees.personalPurgedAt),
              isNotNull(employees.gender),
              isNotNull(employees.dateOfBirth),
              isNotNull(employees.personalEmail),
              isNotNull(employees.personalPhone),
              isNotNull(employees.currentAddress),
              isNotNull(employees.permanentAddress),
              isNotNull(employees.emergencyContact),
            ),
          ),
        ),
      )
      .returning({ id: employees.id });

    // The number, last4 and purged_at change in one UPDATE, or the row fails *_purged_check.
    const identifiers = await tx
      .update(employeeIdentifiers)
      .set({
        valueEnc: null,
        last4: null,
        purgedAt: now,
        version: sql`${employeeIdentifiers.version} + 1`,
        updatedAt: now,
      })
      .where(
        s.where(
          employeeIdentifiers,
          and(
            inArray(employeeIdentifiers.employeeId, leftIds),
            isNull(employeeIdentifiers.purgedAt),
          ),
        ),
      )
      .returning({ id: employeeIdentifiers.id });

    const accounts = await tx
      .update(employeeBankAccounts)
      .set({
        accountNumberEnc: null,
        last4: null,
        purgedAt: now,
        version: sql`${employeeBankAccounts.version} + 1`,
        updatedAt: now,
      })
      .where(
        s.where(
          employeeBankAccounts,
          and(
            inArray(employeeBankAccounts.employeeId, leftIds),
            isNull(employeeBankAccounts.purgedAt),
          ),
        ),
      )
      .returning({ id: employeeBankAccounts.id });

    return people.length + identifiers.length + accounts.length;
  }
}
