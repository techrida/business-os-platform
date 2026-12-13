// The expiry-notice step of the people.daily job (P7 unit H07, section 8i) with the 12 December 2026 security
// corrections. Thirty days before a tracked document of a current employee expires, HR and (for a shared file) the
// employee are told once:
//
// - Recipients are the ACTUAL active readers of this entity, resolved once per step from the current user,
//   membership and role rows (`EmployeeDocumentAccess.readers`), never a role fanout: a user must hold
//   `employee.document.write` AND `employee.document.read` over this employee's record, and an HR-only file also
//   needs `employee.document.restricted.read`. An inactive user, a lost membership or a revoked grant gets nothing.
// - The subject is never told through an HR path, even while holding an HR role. A shared file reaches them only
//   through their own record: an active linked login that may read its own documents. An HR-only file never
//   reaches them at all.
// - The notice is deduplicated by the document and its expiry date (`...:<id>:<expiresOn>`, the employee's own one
//   with `:self`), so a later run for the same date adds nothing and a changed date earns a new notice.
// - The email carries only `employeeName` and a validator-safe `linkPath` (`/people/<id>` for HR, `/me/documents`
//   for the employee): no type, file name or other restricted detail. The bell link may carry the documents tab.
// - The date window is inclusive [day, day + 30]: a document expiring today or exactly 30 days out is due, one
//   already past, further out, or on an exited employee's record is skipped.
// - Marking `expiry_notified_at` is bookkeeping only: no `version` or `updated_at` change, so a form HR has open
//   still saves (section 15 item 7).
import { employeeDocuments, employeeDocumentTypes, employees, scoped } from '@bos/db';
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import { can } from '../../platform/authz/can';
import type { Principal, ResourceRef } from '../../platform/authz/principal';
import type { NotifyService } from '../../platform/notify/notify.service';
import { displayNameOf, employeeResource } from '../employees/employees.rules';
import type { PeopleDailyStep } from '../employees/people-daily.service';
import type { EmployeeDocumentAccess } from './employee-document-access';
import type { EmployeeDocumentTypesService } from './employee-document-types.service';
import { EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS } from './employee-documents.rules';

export const EMPLOYEE_DOCUMENT_EXPIRY_STEP_KEY = 'employee_documents.expiry_notice';
export const EMPLOYEE_DOCUMENT_EXPIRY_STEP_ORDER = 40;

/** One daily run reads at most this many due rows; the rest follow on the next day's run. */
const MAX_DUE_ROWS = 500;

/**
 * Key 'employee_documents.expiry_notice', order 40. A new entity gets its six default types from this step too (no
 * entity-creation hook, as H09 and H11 chose).
 */
export function employeeDocumentExpiryStep(
  types: EmployeeDocumentTypesService,
  notify: NotifyService,
  access: EmployeeDocumentAccess,
): PeopleDailyStep {
  return {
    key: EMPLOYEE_DOCUMENT_EXPIRY_STEP_KEY,
    order: EMPLOYEE_DOCUMENT_EXPIRY_STEP_ORDER,
    run: async (tx, scope, day) => {
      await types.ensureDefaultDocumentTypes(tx, scope);

      const rows = await tx
        .select({
          id: employeeDocuments.id,
          employeeId: employeeDocuments.employeeId,
          visibility: employeeDocuments.visibility,
          expiresOn: employeeDocuments.expiresOn,
          typeName: employeeDocumentTypes.name,
          userId: employees.userId,
          legalName: employees.legalName,
          preferredName: employees.preferredName,
        })
        .from(employeeDocuments)
        .innerJoin(
          employeeDocumentTypes,
          and(
            eq(employeeDocumentTypes.tenantId, employeeDocuments.tenantId),
            eq(employeeDocumentTypes.organizationId, employeeDocuments.organizationId),
            eq(employeeDocumentTypes.id, employeeDocuments.docTypeId),
          ),
        )
        .innerJoin(
          employees,
          and(
            eq(employees.tenantId, employeeDocuments.tenantId),
            eq(employees.organizationId, employeeDocuments.organizationId),
            eq(employees.id, employeeDocuments.employeeId),
          ),
        )
        .where(
          scoped(scope).where(
            employeeDocuments,
            and(
              eq(employeeDocuments.status, 'active'),
              isNotNull(employeeDocuments.expiresOn),
              isNull(employeeDocuments.expiryNotifiedAt),
              sql`${employeeDocuments.expiresOn} <= (${day}::date + ${EMPLOYEE_DOCUMENT_EXPIRY_NOTICE_DAYS}::int)`,
              sql`${employeeDocuments.expiresOn} >= ${day}::date`,
              ne(employees.status, 'exited'),
            ),
          ),
        )
        .orderBy(asc(employeeDocuments.expiresOn), asc(employeeDocuments.id))
        .limit(MAX_DUE_ROWS);
      if (rows.length === 0) return 0;

      // Once per entity and step: every row is resolved against the same current readers.
      const readers = await access.readers(tx, scope);
      const now = new Date();
      const dueIds: string[] = [];

      for (const row of rows) {
        const expiresOn = row.expiresOn;
        if (expiresOn === null) continue;
        const name = displayNameOf(row);
        const ref = employeeResource({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: row.userId,
        });
        const subjectUserId = row.userId?.toLowerCase() ?? null;
        const hrLink = `/people/${row.employeeId}?tab=documents`;
        // The email validator refuses a query string, so the email opens the record's default tab.
        const hrLinkPath = `/people/${row.employeeId}`;
        let recipients = 0;

        for (const reader of readers) {
          if (isTheSubject(reader, subjectUserId)) continue;
          if (!mayNotifyAsHr(reader, ref, row.visibility)) continue;
          recipients += 1;
          await notify.notifyUser(tx, {
            userId: reader.userId,
            title: 'Document expiring',
            body: `${name}'s ${row.typeName} expires on ${expiresOn}.`,
            link: hrLink,
            email: {
              template: 'people.document.expiring',
              vars: { employeeName: name, linkPath: hrLinkPath },
            },
            dedupeKey: noticeKey(row.id, expiresOn),
          });
        }

        if (row.visibility === 'shared_with_employee' && subjectUserId !== null) {
          const subject = readers.find((reader) => reader.userId.toLowerCase() === subjectUserId);
          if (subject !== undefined && can(subject, 'employee.document.read', ref).allowed) {
            recipients += 1;
            await notify.notifyUser(tx, {
              userId: subject.userId,
              title: 'Your document is expiring',
              body: `Your ${row.typeName} expires on ${expiresOn}.`,
              link: '/me/documents',
              email: {
                template: 'people.document.expiring',
                vars: { employeeName: name, linkPath: '/me/documents' },
              },
              dedupeKey: `${noticeKey(row.id, expiresOn)}:self`,
            });
          }
        }
        if (recipients > 0) dueIds.push(row.id);
      }

      // Bookkeeping only: an open HR form must still save, so neither the version nor `updated_at` moves.
      await tx
        .update(employeeDocuments)
        .set({ expiryNotifiedAt: now })
        .where(scoped(scope).where(employeeDocuments, inArray(employeeDocuments.id, dueIds)));

      return dueIds.length;
    },
  };
}

/** `people.document.expiring:<document id>:<expiry date>`; the employee's own notice adds `:self`. */
function noticeKey(documentId: string, expiresOn: string): string {
  return `people.document.expiring:${documentId}:${expiresOn}`;
}

/** The employee whose document it is never receives the HR notice, even while holding an HR-capable role. */
function isTheSubject(reader: Principal, subjectUserId: string | null): boolean {
  return subjectUserId !== null && reader.userId.toLowerCase() === subjectUserId;
}

/**
 * An HR-side recipient: actual write AND read over this employee's record now, plus the restricted grant for an
 * HR-only file. The write grant is what makes the notice actionable; the read grant proves the file is visible.
 */
function mayNotifyAsHr(
  reader: Principal,
  ref: ResourceRef | undefined,
  visibility: 'shared_with_employee' | 'hr_only',
): boolean {
  if (!can(reader, 'employee.document.write', ref).allowed) return false;
  if (!can(reader, 'employee.document.read', ref).allowed) return false;
  if (visibility === 'hr_only' && !can(reader, 'employee.document.restricted.read', ref).allowed)
    return false;
  return true;
}
