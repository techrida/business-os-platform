import { randomUUID } from 'node:crypto';

import {
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type ContractClause,
  type ContractDto,
  type QuotationDto,
  type TemplateBlock,
} from '@bos/contracts';
import { opportunities, type DbHandle } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import type { SettingsService } from '../../../platform/settings/settings.service';
import { DocumentTemplatesService } from '../../document-templates/document-templates.service';
import { LeadLostReasonsService } from '../../leads/lost-reasons.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { DraftingService } from '../../quotations/drafting/drafting.service';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../../quotations/outcome/record-outcome.service';
import { PricingService } from '../../quotations/pricing/pricing.service';
import { ContractDraftingService } from '../contract-drafting.service';
import { ContractsService } from '../contracts.service';
import { InAppESign } from '../esign/in-app-esign';

export const FIXED_PRICE_BLOCKS: TemplateBlock[] = [
  {
    key: 'parties',
    title: 'Parties',
    body: 'This agreement is between {{issuer.legal_name}} and {{customer.legal_name}}.',
    shown: true,
  },
  {
    key: 'price',
    title: 'Price',
    body: 'The contract price is {{contract.amount}}.',
    shown: true,
  },
];

export const NDA_BLOCKS: TemplateBlock[] = [
  {
    key: 'parties',
    title: 'Parties',
    body: 'This agreement is between {{issuer.legal_name}} and {{customer.legal_name}}.',
    shown: true,
  },
  {
    key: 'confidentiality',
    title: 'Confidentiality',
    body: 'Each party keeps the other party information confidential.',
    shown: true,
  },
];

/** Runs `fn` as the HTTP request of `principal`, as the tenancy interceptor binds it. */
export function runAsPrincipal<T>(principal: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-correlation', () => {
    bindIdentity({
      tenantId: principal.tenantId,
      organizationId: principal.organizationId,
      orgKind: principal.orgKind,
      partyId: principal.partyId,
      idpOrgId: principal.idpOrgId,
      userId: principal.zitadelUserId,
      roles: principal.roles,
      departmentId: principal.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(principal);
    return fn();
  });
}

/** The status and error body of a rejected call; fails the test when it resolves. */
export async function refusal(
  promise: Promise<unknown>,
): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** The contract's clauses with the body of the first one changed. */
export const oneBodyChanged = (c: ContractDto): ContractClause[] =>
  c.currentVersion.clauses.map((cl, i) =>
    i === 0 ? { ...cl, body: `${cl.body} Changed by the owner.` } : cl,
  );

export function createContractServices(deps: {
  db: Db;
  caller: { current: () => { scope: TxScope; actor: Actor; principal: Principal } };
  authz: AuthzService;
  audit: AuditService;
  settings: SettingsService;
  notify: NotifyService;
  money: MoneyService;
  now: Date;
}) {
  const quotationDrafting = new DraftingService(
    deps.db,
    new NumberingService(),
    new PricingService(deps.money),
    deps.authz,
    deps.audit,
    deps.caller,
    new CurrencyEnabledService(deps.settings),
  );
  const opportunitiesService = new OpportunitiesService(
    deps.db,
    deps.authz,
    deps.audit,
    deps.caller,
    new LeadLostReasonsService(deps.db, deps.audit, deps.caller),
  );
  const outcomes = new QuotationOutcomeService(
    deps.settings,
    opportunitiesService,
    deps.notify,
    deps.audit,
    () => deps.now,
  );
  const recorder = new RecordOutcomeService(
    deps.db,
    outcomes,
    deps.authz,
    deps.notify,
    deps.caller,
  );
  const templates = new DocumentTemplatesService(
    deps.db,
    new AuthzService(deps.db, undefined as never),
    deps.audit,
    deps.settings,
    null,
    () => deps.now,
  );
  const contracts = new ContractsService(
    deps.db,
    deps.caller,
    deps.audit,
    new InAppESign(deps.audit),
    () => deps.now,
  );
  const drafting = new ContractDraftingService(
    deps.db,
    deps.caller,
    deps.audit,
    new NumberingService(),
    deps.settings,
    templates,
    contracts,
    () => deps.now,
  );
  return { quotationDrafting, opportunitiesService, recorder, contracts, drafting };
}

export async function seedContractOpportunity(
  db: Db,
  scope: TxScope,
  fixture: { customerPartyId: string; ownerUserId: string },
): Promise<string> {
  const [row] = await withTx(db, scope, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scope,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme platform',
        customerId: fixture.customerPartyId,
        ownerUserId: fixture.ownerUserId,
        stage: 'qualified',
      })
      .returning({ id: opportunities.id }),
  );
  return row!.id;
}

export async function insertContractTemplate(
  db: Db,
  scope: TxScope,
  opts: {
    contractType: string;
    blocks: readonly TemplateBlock[];
    status?: 'draft' | 'published';
    isDefault?: boolean;
    now: Date;
  },
): Promise<string> {
  const status = opts.status ?? 'published';
  const isDefault = opts.isDefault ?? true;
  const rows = await withTx(db, scope, systemActor('test'), (tx) =>
    tx.execute<{ id: string }>(
      sql`INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
            status, layout, blocks, signature_block, is_default, published_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'contract', ${opts.contractType},
                  ${`Contract ${opts.contractType} ${randomUUID().slice(0, 6)}`}, ${status}, 'banded',
                  ${JSON.stringify(opts.blocks)}::jsonb, ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb,
                  ${isDefault}, ${status === 'published' ? opts.now.toISOString() : null}::timestamptz)
          RETURNING id`,
    ),
  );
  return rows.rows[0]!.id;
}

export async function seedContractQuotation(deps: {
  db: Db;
  ownerPool: DbHandle['pool'];
  scope: TxScope;
  fixture: { customerPartyId: string; ownerUserId: string; taxCodeVat13Id: string };
  quotationDrafting: DraftingService;
  opportunitiesService: OpportunitiesService;
  recorder: RecordOutcomeService;
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  stage: 'approved' | 'accepted';
  unitPrice: string;
  issueDate: string;
  decidedOn: string;
}): Promise<QuotationDto> {
  const opportunityId = await seedContractOpportunity(deps.db, deps.scope, deps.fixture);
  const q = await deps.quotationDrafting.create(
    {
      supplyType: 'service',
      opportunityId,
      currency: 'NPR',
      issueDate: deps.issueDate,
      validUntil: '2026-12-09',
      lines: [
        {
          description: 'Platform build',
          uom: 'lot',
          quantity: '1',
          unitPrice: deps.unitPrice,
          taxCodeId: deps.fixture.taxCodeVat13Id,
        },
      ],
    },
    `create-${randomUUID()}`,
  );
  const versionId = q.currentVersionId;
  await withTx(deps.db, deps.scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.quotation_versions
             SET status = 'submitted', submitted_at = now(), version = version + 1,
                 content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea)
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    if (deps.stage === 'accepted') {
      await tx.execute(
        sql`UPDATE app.quotation_versions SET status = 'sent', sent_at = now(), version = version + 1
             WHERE id = ${versionId}`,
      );
      await deps.opportunitiesService.markQuotationSent(tx, q.opportunityId);
    }
  });
  if (deps.stage === 'accepted') {
    const { rows } = await deps.ownerPool.query<{ version: number }>(
      'SELECT version FROM app.quotation_versions WHERE id = $1',
      [versionId],
    );
    await deps.run(() =>
      deps.recorder.record(
        q.id,
        versionId,
        {
          outcome: 'accepted',
          decidedOn: deps.decidedOn,
          evidenceKinds: ['signed_quote'],
          expectedVersion: rows[0]!.version,
        },
        `accept-${randomUUID()}`,
      ),
    );
  }
  return q;
}
