// PartyContactsService: the shared contacts of an organization (party_contacts + party_contact_phones +
// party_contact_emails). Contacts are shared across every role of the party; the per-role use flags (R-4:
// receives_billing, receives_procurement, portal_contact) say how each role context uses them.
// Q-2 is enforced here in the app (no DB trigger): the last live contact cannot be removed.
import {
  type CreatePartyContactBody,
  type PartyContactDto,
  type UpdatePartyContactBody,
} from '@bos/contracts';
import { partyContacts } from '@bos/db';
import { ConflictException, Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';

import { can as decide } from '../../platform/authz/can';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import {
  emailsForCreate,
  emailsForUpdate,
  loadContactEmails,
  normalizeEmailList,
  primaryEmailOf,
  replaceContactEmails,
} from './party-contact-emails';
import { loadContactPhones, replaceContactPhones } from './party-contact-phones';
import { PartiesCaller } from './parties.caller';
import { chooseBillingEmail } from './parties.normalize';
import {
  assertPartyStaff,
  isUnique,
  loadPartyRoles,
  loadPartyRow,
  partyContactNotFound,
  partyNotFound,
  partyTenantPolicyIndex,
  roleWritePermission,
  toPartyContactDto,
} from './parties.shared';
import { PARTIES_CLOCK, type RemovePartyContactBody } from './parties.types';

type ContactRow = typeof partyContacts.$inferSelect;

/** One recipient of an invoice or payment reminder (I-1). */
export interface BillingRecipient {
  contactId: string;
  fullName: string;
  /** The billing-labelled email when present, else the contact's primary email. */
  email: string;
}

const primaryContactExists = () =>
  new ConflictException({
    code: 'primary_contact_exists',
    message: 'This party already has a primary contact',
  });

const lastPrimaryContact = () =>
  new ConflictException({
    code: 'last_primary_contact',
    message: 'Choose another contact as primary first.',
  });

const contactRemoved = () =>
  new ConflictException({ code: 'contact_removed', message: 'This contact was removed.' });

const lastLiveContact = () =>
  new ConflictException({
    code: 'last_contact',
    message: 'A party needs at least one contact; add another contact before removing this one.',
  });

@Injectable()
export class PartyContactsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: PartiesCaller,
    @Optional() @Inject(PARTIES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** GET /v1/parties/:id/contacts: the live contacts, primary first. */
  async list(partyId: string): Promise<PartyContactDto[]> {
    const { scope, actor, principal } = this.caller.current();
    this.authz.assert('partners.read');
    if (principal.orgKind !== 'staff' && principal.partyId !== partyId) throw partyNotFound();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const party = await loadPartyRow(tx, scope.tenantId, partyId);
        if (party === undefined) throw partyNotFound();
        return this.contactsOf(tx, scope.tenantId, partyId);
      },
      READ_ONLY,
    );
  }

  /** The live contacts of a party for another service or test, primary first. */
  async contactsOf(
    q: Db | DbTransaction,
    tenantId: string,
    partyId: string,
  ): Promise<PartyContactDto[]> {
    const rows = await q
      .select()
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, tenantId),
          eq(partyContacts.partyId, partyId),
          isNull(partyContacts.removedAt),
        ),
      )
      .orderBy(
        sql`${partyContacts.isPrimary} DESC`,
        asc(partyContacts.sortOrder),
        asc(partyContacts.fullName),
        asc(partyContacts.id),
      );
    const ids = rows.map((row) => row.id);
    const phones = await loadContactPhones(q, tenantId, ids);
    const emails = await loadContactEmails(q, tenantId, ids);
    return rows.map((row) =>
      toPartyContactDto(row, phones.get(row.id) ?? [], emails.get(row.id) ?? []),
    );
  }

  /** POST /v1/parties/:id/contacts. */
  async create(partyId: string, body: CreatePartyContactBody): Promise<PartyContactDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.requirePartyForWrite(tx, scope, principal, partyId);
      return this.createInTx(tx, scope, partyId, body, now);
    });
  }

  /**
   * The contact insert inside the caller's transaction. No permission check: the caller decides who may write.
   */
  async createInTx(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
    body: CreatePartyContactBody,
    now: Date,
  ): Promise<PartyContactDto> {
    const emailList = normalizeEmailList(emailsForCreate(body));
    const emailNorm = emailList.length === 0 ? null : primaryEmailOf(emailList);
    let row: ContactRow;
    try {
      const [inserted] = await tx
        .insert(partyContacts)
        .values({
          tenantId: scope.tenantId,
          partyId,
          fullName: body.fullName,
          title: body.title ?? null,
          emailNorm,
          country: body.country,
          isPrimary: body.isPrimary,
          receivesBilling: body.receivesBilling,
          receivesProcurement: body.receivesProcurement,
          portalContact: body.portalContact,
          sortOrder: 0,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (inserted === undefined) throw new Error('party_contacts insert returned no row');
      row = inserted;
    } catch (error) {
      if (isUnique(error, partyTenantPolicyIndex)) throw primaryContactExists();
      throw error;
    }
    if (body.phones.length > 0) {
      await replaceContactPhones(tx, {
        tenantId: scope.tenantId,
        contactId: row.id,
        phones: body.phones,
      });
    }
    if (emailList.length > 0) {
      await replaceContactEmails(tx, {
        tenantId: scope.tenantId,
        contactId: row.id,
        emails: emailList,
      });
    }
    const phones = await loadContactPhones(tx, scope.tenantId, [row.id]);
    const emails = await loadContactEmails(tx, scope.tenantId, [row.id]);
    return toPartyContactDto(row, phones.get(row.id) ?? [], emails.get(row.id) ?? []);
  }

  /** PATCH /v1/parties/:id/contacts/:contactId. */
  async update(
    partyId: string,
    contactId: string,
    body: UpdatePartyContactBody,
  ): Promise<PartyContactDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      await this.requirePartyForWrite(tx, scope, principal, partyId);
      const contact = await this.lockContact(tx, scope.tenantId, partyId, contactId);
      if (contact.removedAt !== null) throw contactRemoved();
      if (body.isPrimary === false && contact.isPrimary) throw lastPrimaryContact();
      if (body.isPrimary === true && !contact.isPrimary) {
        await tx
          .update(partyContacts)
          .set({
            isPrimary: false,
            version: sql`${partyContacts.version} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(partyContacts.tenantId, scope.tenantId),
              eq(partyContacts.partyId, partyId),
              eq(partyContacts.isPrimary, true),
              isNull(partyContacts.removedAt),
              ne(partyContacts.id, contactId),
            ),
          );
      }
      const rawEmails = emailsForUpdate(body);
      const emailList = rawEmails === undefined ? undefined : normalizeEmailList(rawEmails);
      const emailNorm = emailList === undefined ? undefined : primaryEmailOf(emailList);
      const set: Partial<typeof partyContacts.$inferInsert> = {
        ...(body.fullName !== undefined && { fullName: body.fullName }),
        ...(body.title !== undefined && { title: body.title }),
        ...(body.country !== undefined && { country: body.country }),
        ...(body.receivesBilling !== undefined && { receivesBilling: body.receivesBilling }),
        ...(body.receivesProcurement !== undefined && {
          receivesProcurement: body.receivesProcurement,
        }),
        ...(body.portalContact !== undefined && { portalContact: body.portalContact }),
        ...(body.isPrimary !== undefined && { isPrimary: body.isPrimary }),
        ...(emailNorm !== undefined && { emailNorm }),
      };
      let row: ContactRow;
      try {
        row = await updateVersioned(tx, partyContacts, contactId, body.expectedVersion, {
          ...set,
          updatedAt: now,
        });
      } catch (error) {
        if (isUnique(error, partyTenantPolicyIndex)) throw primaryContactExists();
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
      const phones = await loadContactPhones(tx, scope.tenantId, [contactId]);
      const emails = await loadContactEmails(tx, scope.tenantId, [contactId]);
      return toPartyContactDto(row, phones.get(contactId) ?? [], emails.get(contactId) ?? []);
    });
  }

  /** DELETE /v1/parties/:id/contacts/:contactId: soft-removes a contact, refusing the last live one (Q-2). */
  async remove(partyId: string, contactId: string, body: RemovePartyContactBody): Promise<void> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    await withTx(this.db, scope, actor, async (tx) => {
      await this.requirePartyForWrite(tx, scope, principal, partyId);
      const contact = await this.lockContact(tx, scope.tenantId, partyId, contactId);
      if (contact.removedAt !== null) throw contactRemoved();
      const [countRow] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(partyContacts)
        .where(
          and(
            eq(partyContacts.tenantId, scope.tenantId),
            eq(partyContacts.partyId, partyId),
            isNull(partyContacts.removedAt),
          ),
        );
      if ((countRow?.n ?? 0) <= 1) throw lastLiveContact();
      await updateVersioned(tx, partyContacts, contactId, body.expectedVersion, {
        removedAt: now,
        removedBy: principal.userId,
        isPrimary: false,
        receivesBilling: false,
        receivesProcurement: false,
        portalContact: false,
        updatedAt: now,
      });
      if (contact.isPrimary) {
        const [next] = await tx
          .select({ id: partyContacts.id })
          .from(partyContacts)
          .where(
            and(
              eq(partyContacts.tenantId, scope.tenantId),
              eq(partyContacts.partyId, partyId),
              isNull(partyContacts.removedAt),
              ne(partyContacts.id, contactId),
            ),
          )
          .orderBy(
            asc(partyContacts.sortOrder),
            asc(partyContacts.createdAt),
            asc(partyContacts.id),
          )
          .limit(1);
        if (next !== undefined) {
          await tx
            .update(partyContacts)
            .set({
              isPrimary: true,
              version: sql`${partyContacts.version} + 1`,
              updatedAt: now,
            })
            .where(and(eq(partyContacts.tenantId, scope.tenantId), eq(partyContacts.id, next.id)));
        }
      }
    });
  }

  /**
   * I-1: the contacts that receive invoices and payment reminders (`receives_billing`) with the address each is
   * mailed at: its `'billing'`-labelled email when it has one, else its primary email. Contacts without any email
   * are left out.
   */
  async resolveBillingRecipients(
    tx: DbTransaction,
    scope: TxScope,
    partyId: string,
  ): Promise<BillingRecipient[]> {
    const rows = await tx
      .select()
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, scope.tenantId),
          eq(partyContacts.partyId, partyId),
          eq(partyContacts.receivesBilling, true),
          isNull(partyContacts.removedAt),
        ),
      )
      .orderBy(
        sql`${partyContacts.isPrimary} DESC`,
        asc(partyContacts.sortOrder),
        asc(partyContacts.fullName),
        asc(partyContacts.id),
      );
    const emails = await loadContactEmails(
      tx,
      scope.tenantId,
      rows.map((row) => row.id),
    );
    const recipients: BillingRecipient[] = [];
    for (const row of rows) {
      const email = chooseBillingEmail(row, emails.get(row.id) ?? []);
      if (email !== null) {
        recipients.push({ contactId: row.id, fullName: row.fullName, email });
      }
    }
    return recipients;
  }

  /** The contact of this party, locked for the change; 404 when it is missing or another party's. */
  private async lockContact(
    tx: DbTransaction,
    tenantId: string,
    partyId: string,
    contactId: string,
  ): Promise<ContactRow> {
    const [row] = await tx
      .select()
      .from(partyContacts)
      .where(
        and(
          eq(partyContacts.tenantId, tenantId),
          eq(partyContacts.partyId, partyId),
          eq(partyContacts.id, contactId),
        ),
      )
      .for('update');
    if (row === undefined) throw partyContactNotFound();
    return row;
  }

  /**
   * 404 when the party is not in this tenant; 403 when the caller is not staff or holds no write permission for
   * any role the party holds (and is not an admin, admin.roles.write).
   */
  private async requirePartyForWrite(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    partyId: string,
  ): Promise<void> {
    assertPartyStaff(principal);
    const party = await loadPartyRow(tx, scope.tenantId, partyId);
    if (party === undefined) throw partyNotFound();
    if (decide(principal, 'admin.roles.write').allowed) return;
    const roles = (await loadPartyRoles(tx, scope.tenantId, [partyId])).get(partyId) ?? [];
    const allowed = roles.some((role) => decide(principal, roleWritePermission(role)).allowed);
    if (!allowed) {
      const fallback = roles.length > 0 ? roleWritePermission(roles[0]!) : 'admin.roles.write';
      this.authz.assert(fallback);
    }
  }
}
