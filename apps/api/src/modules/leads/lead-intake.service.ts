// LeadIntakeService (C31, US-118): a lead from the public website form, created inside the caller's transaction. The
// public route (X-S11, `POST /v1/public/leads`) opens the transaction, calls `intake`, and nudges the notice drainer
// after its commit. Serves the NFRs "no double effects" (a repeat with the same website id returns the first lead,
// before any number is taken, so the LD series gets no gap) and "every change is audited" (a `lead.intake` event).
import { type LeadIngestBody, phoneCountryFromE164 } from '@bos/contracts';
import { leads, scoped } from '@bos/db';
import { ConflictException, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { pgErrorCode } from '../../platform/db/busy';
import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { readSetting } from '../../platform/settings/settings.service';
import { loadAssignmentParties } from './lead-assignee';
import { defaultSalesOwner } from './lead-assignment-rule';
import { phonesSearchText, replaceLeadPhones } from './lead-phones';
import { LEAD_SERIES } from './leads.service';

@Injectable()
export class LeadIntakeService {
  constructor(
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
  ) {}

  /**
   * A website lead (US-118), inside the caller's transaction. Idempotent on `input.externalRef` (stored in
   * leads.source_key). Source `website`, stage `new`, owner from `crm.default_lead_owner`, else the Sales head, else
   * none. The caller nudges the notice drainer after its commit (`NotifyService.nudge`).
   */
  async intake(
    tx: DbTransaction,
    scope: TxScope,
    _actor: Actor,
    input: LeadIngestBody,
  ): Promise<{ leadId: string; created: boolean }> {
    const sourceKey = input.externalRef ?? null;
    const now = new Date();
    if (sourceKey !== null) {
      const [found] = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(scoped(scope).where(leads, eq(leads.sourceKey, sourceKey)))
        .limit(1);
      if (found !== undefined) return { leadId: found.id, created: false };
    }

    // The rule of LeadsService.fallbackOwner: the configured default owner while they are active staff of the
    // entity, else the Sales head. The caller is a machine with no principal, so the entity's staff are the candidates.
    const parties = await loadAssignmentParties(tx, scope);
    const configured = (await readSetting(tx, scope, 'crm.default_lead_owner')).value;
    const ownerUserId =
      configured !== null && parties.some((p) => p.userId === configured)
        ? configured
        : defaultSalesOwner(parties);

    const country = input.phone === undefined ? 'NP' : (phoneCountryFromE164(input.phone) ?? 'NP');
    const phones =
      input.phone === undefined
        ? []
        : [{ country, e164: input.phone, label: null, isPrimary: true }];

    const { number } = await this.numbering.issue(tx, LEAD_SERIES, now);
    let row: typeof leads.$inferSelect;
    try {
      const [inserted] = await tx
        .insert(leads)
        .values({
          ...scope,
          number,
          title: input.companyName,
          source: 'website',
          campaign: input.campaign ?? null,
          ownerUserId,
          companyName: input.companyName,
          contactName: input.contactName,
          emailNorm: input.email === undefined ? null : input.email.trim().toLowerCase(),
          country,
          phonesSearch: phonesSearchText(phones),
          requirement: input.message ?? null,
          notes: input.pageUrl === undefined ? null : `Page: ${input.pageUrl}`,
          stage: 'new',
          createdByUserId: null,
          sourceKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      row = inserted!;
    } catch (error) {
      // Another request with the same website id committed first (leads_one_source_key_idx); this transaction is
      // already aborted, so the caller answers 409 and the public route's own idempotency replays the first answer.
      if (pgErrorCode(error) === '23505') {
        throw new ConflictException({
          code: 'conflict',
          message: 'This submission is being recorded already.',
        });
      }
      throw error;
    }
    await replaceLeadPhones(tx, { ...scope, leadId: row.id, phones });
    await this.audit.record(tx, {
      action: 'lead.intake',
      entityType: 'leads',
      entityId: row.id,
      after: { number, source: 'website', ownerUserId, sourceKey },
    });
    if (ownerUserId !== null) {
      const linkPath = `/leads/${row.id}`;
      await this.notify.notifyUser(tx, {
        userId: ownerUserId,
        title: `Lead ${number} assigned to you`,
        body: `A website enquiry from ${input.companyName} was assigned to you as lead ${number}.`,
        link: linkPath,
        email: {
          template: 'crm.assigned',
          vars: { entityType: 'lead', entityName: number, assignerName: 'Website', linkPath },
        },
        dedupeKey: `crm.assigned:lead:${row.id}:1`,
      });
    }
    return { leadId: row.id, created: true };
  }
}
