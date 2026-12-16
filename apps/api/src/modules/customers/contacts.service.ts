// CustomerContactsService (C31): edit and remove one contact of a customer, and the customer's reminder opt-out.
// Serves the NFRs "every change is audited" (all writes in withTx, plus a domain event per change), "no lost
// updates" (expectedVersion through updateVersioned) and "authorization is deny-by-default" (the customer is
// looked up in the caller's tenant and scope first, so a contact or customer the caller may not reach is a 404).
// A removed contact keeps its row: leads, opportunities, activities and documents that name it keep reading it.
import {
  type ContactDto,
  type RemindersOptOutDto,
  type RemoveContactBody,
  type SetRemindersOptOutBody,
  type UpdateContactBody,
} from '@bos/contracts';
import { customerContacts, customers } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, eq, ne, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can as decide, type Principal, type ResourceRef } from '../../platform/authz/can';
import { AuthzService } from '../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { withTx } from '../../platform/db/tx';
import {
  emailsForUpdate,
  loadContactEmails,
  primaryEmailOf,
  replaceContactEmails,
} from './contact-emails';
import { loadContactPhones, replaceContactPhones } from './contact-phones';
import { CustomersCaller } from './customers.caller';
import { CUSTOMERS_CLOCK, CustomersService, customerRef, toContactDto } from './customers.service';

type ContactRow = typeof customerContacts.$inferSelect;

const PRIMARY_CONTACT_INDEX = 'customer_contacts_tenant_customer_primary_unique';
/** Either grant lets a caller change the reminder opt-out. */
const OPT_OUT_GRANTS = ['settings.finance.write', 'customers.credit_limit.write'] as const;

const contactRemoved = () =>
  new ConflictException({ code: 'contact_removed', message: 'This contact was removed.' });
const lastPrimaryContact = () =>
  new ConflictException({
    code: 'last_primary_contact',
    message: 'A customer needs a primary contact. Choose another one first.',
  });

/** True when `error` (or the pg error drizzle wraps as `cause`) is a unique violation of `constraint`. */
function isUnique(error: unknown, constraint: string): boolean {
  for (
    let e: unknown = error, depth = 0;
    typeof e === 'object' && e !== null && depth < 3;
    depth++
  ) {
    const {
      code,
      constraint: name,
      cause,
    } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && code.length === 5) {
      return code === '23505' && name === constraint;
    }
    e = cause;
  }
  return false;
}

/** The fields `body` sends, as contact columns (the email scalar is the primary email of the resolved list). */
function contactSet(
  body: UpdateContactBody,
  emailNorm: string | null | undefined,
): Partial<ContactRow> {
  return {
    ...(body.fullName !== undefined && { fullName: body.fullName }),
    ...(emailNorm !== undefined && { emailNorm }),
    ...(body.country !== undefined && { country: body.country }),
    ...(body.title !== undefined && { title: body.title }),
    ...(body.isPrimary !== undefined && { isPrimary: body.isPrimary }),
    ...(body.receivesBilling !== undefined && { receivesBilling: body.receivesBilling }),
  };
}

/** The values of `row` for the keys of `set`, for the audit images. */
function pick(row: ContactRow, set: Partial<ContactRow>): Record<string, unknown> {
  return Object.fromEntries(Object.keys(set).map((key) => [key, row[key as keyof ContactRow]]));
}

@Injectable()
export class CustomerContactsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: CustomersCaller,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    @Optional() @Inject(CUSTOMERS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async update(
    customerId: string,
    contactId: string,
    body: UpdateContactBody,
  ): Promise<ContactDto> {
    const { scope, actor } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.customers.writableCustomer(tx, customerId, 'customer.write');
      const contact = await this.lockContact(tx, scope.tenantId, customerId, contactId);
      if (contact.removedAt !== null) throw contactRemoved();
      if (body.isPrimary === false && contact.isPrimary) throw lastPrimaryContact();
      if (body.isPrimary === true && !contact.isPrimary) {
        // The partial unique index allows one main contact, so the old one is demoted first, in this transaction.
        const demoted = await tx
          .update(customerContacts)
          .set({ isPrimary: false, version: sql`${customerContacts.version} + 1`, updatedAt: now })
          .where(
            and(
              eq(customerContacts.tenantId, scope.tenantId),
              eq(customerContacts.customerId, customerId),
              eq(customerContacts.isPrimary, true),
              ne(customerContacts.id, contactId),
            ),
          )
          .returning({ id: customerContacts.id });
        for (const { id } of demoted) {
          await this.audit.record(tx, {
            action: 'customer_contact.updated',
            entityType: 'customer_contacts',
            entityId: id,
            before: { isPrimary: true },
            after: { isPrimary: false },
          });
        }
      }
      const emailList = emailsForUpdate(body);
      const emailNorm = emailList === undefined ? undefined : primaryEmailOf(emailList);
      const set = contactSet(body, emailNorm);
      let row: ContactRow;
      try {
        row = await updateVersioned(tx, customerContacts, contactId, body.expectedVersion, {
          ...set,
          updatedAt: now,
        });
      } catch (error) {
        if (isUnique(error, PRIMARY_CONTACT_INDEX)) {
          throw new ConflictException({
            code: 'primary_contact_exists',
            message: 'This customer already has a primary contact',
          });
        }
        throw error;
      }
      if (body.phones !== undefined) {
        await replaceContactPhones(tx, {
          tenantId: scope.tenantId,
          contactId,
          phones: body.phones,
        });
      }
      if (emailList !== undefined) {
        await replaceContactEmails(tx, {
          tenantId: scope.tenantId,
          contactId,
          emails: emailList,
        });
      }
      await this.audit.record(tx, {
        action: 'customer_contact.updated',
        entityType: 'customer_contacts',
        entityId: contactId,
        before: pick(contact, set),
        after: {
          ...pick(row, set),
          ...(body.phones !== undefined && { phonesChanged: true }),
          ...(emailList !== undefined && { emailsChanged: true }),
        },
      });
      const phones = await loadContactPhones(tx, scope.tenantId, [contactId]);
      const emails = await loadContactEmails(tx, scope.tenantId, [contactId]);
      return toContactDto(row, phones.get(contactId) ?? [], emails.get(contactId) ?? []);
    });
  }

  async remove(customerId: string, contactId: string, body: RemoveContactBody): Promise<void> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    await withTx(this.db, scope, actor, async (tx) => {
      await this.customers.writableCustomer(tx, customerId, 'customer.write');
      const contact = await this.lockContact(tx, scope.tenantId, customerId, contactId);
      if (contact.removedAt !== null) throw contactRemoved();
      if (contact.isPrimary) throw lastPrimaryContact();
      // A removed contact also stops receiving bills, so a reader that forgets removed_at never mails them.
      await updateVersioned(tx, customerContacts, contactId, body.expectedVersion, {
        removedAt: now,
        removedBy: principal.userId,
        receivesBilling: false,
        updatedAt: now,
      });
      await this.audit.record(tx, {
        action: 'customer_contact.removed',
        entityType: 'customer_contacts',
        entityId: contactId,
        before: { removedAt: null, receivesBilling: contact.receivesBilling },
        after: { removedAt: now.toISOString(), removedBy: principal.userId },
      });
    });
  }

  async setRemindersOptOut(
    customerId: string,
    body: SetRemindersOptOutBody,
  ): Promise<RemindersOptOutDto> {
    const { scope, actor, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    this.assertHoldsOptOutGrant(principal);
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.customers.writableCustomer(tx, customerId, 'customer.read');
      this.assertHoldsOptOutGrant(principal, customerRef(row, principal));
      // Checked after the tenant-scoped lookup, so a customer of another tenant is a 404, never a 400.
      if (body.optOut && body.reason === undefined) {
        throw new BadRequestException({
          code: 'opt_out_reason_required',
          message: 'Give a reason for stopping reminders.',
        });
      }
      const updated = await updateVersioned(tx, customers, customerId, body.expectedVersion, {
        remindersOptOut: body.optOut,
        remindersOptOutReason: body.optOut ? (body.reason ?? null) : null,
        updatedAt: this.clock(),
      });
      await this.audit.record(tx, {
        action: 'customer.reminders_opt_out_changed',
        entityType: 'customers',
        entityId: customerId,
        before: {
          remindersOptOut: row.remindersOptOut,
          remindersOptOutReason: row.remindersOptOutReason,
        },
        after: {
          remindersOptOut: updated.remindersOptOut,
          remindersOptOutReason: updated.remindersOptOutReason,
        },
      });
      return {
        remindersOptOut: updated.remindersOptOut,
        remindersOptOutReason: updated.remindersOptOutReason,
      };
    });
  }

  /** 403 unless the caller holds one of the opt-out grants (on `ref` when given, else at all). */
  private assertHoldsOptOutGrant(p: Principal, ref?: ResourceRef): void {
    if (OPT_OUT_GRANTS.some((grant) => decide(p, grant, ref).allowed)) return;
    this.authz.assert(OPT_OUT_GRANTS[0], ref);
  }

  /** The contact of this customer, locked for the change; 404 when it is missing or another customer's. */
  private async lockContact(
    tx: DbTransaction,
    tenantId: string,
    customerId: string,
    contactId: string,
  ): Promise<ContactRow> {
    const [row] = await tx
      .select()
      .from(customerContacts)
      .where(
        and(
          eq(customerContacts.tenantId, tenantId),
          eq(customerContacts.customerId, customerId),
          eq(customerContacts.id, contactId),
        ),
      )
      .for('update');
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Contact not found' });
    }
    return row;
  }
}
