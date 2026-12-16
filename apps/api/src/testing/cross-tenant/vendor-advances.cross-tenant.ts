// Record builder for the vendor-advance apply route (P7 unit F13): a confirmed advance and a payable bill in tenant A.
import { randomInt, randomUUID } from 'node:crypto';

import { createCostCenter, createDepartment, createParty, createStaffUser } from '@bos/db';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

/** Valid UUID for the bill open item body, so tenant B reaches the tenant-scoped lookup. */
const BILL_OPEN_ITEM_ID = '00000000-0000-4000-8000-000000000001';

function fiscalYearFor(date: string): { label: string; range: ReturnType<typeof bsYearRange> } {
  const gregorianYear = Number(date.slice(0, 4));
  for (let year = gregorianYear + 55; year <= gregorianYear + 58; year += 1) {
    const label = `${year}/${String((year + 1) % 100).padStart(2, '0')}`;
    const range = bsYearRange(label);
    if (range.start <= date && date <= range.end) return { label, range };
  }
  throw new Error(`cross-tenant: no Nepali fiscal year contains ${date}`);
}

async function buildAdvance(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>> {
  const scope = {
    tenantId: ctx.tenantA.tenantId,
    organizationId: ctx.tenantA.organizationId,
  };
  const { userId: recorder } = await createStaffUser(ctx.ownerPool, {
    ...scope,
    idpOrgId: ctx.tenantA.idpOrgId,
    roleKeys: ['finance'],
  });
  const { partyId: vendorId } = await createParty(ctx.ownerPool, {
    ...scope,
    kind: 'vendor',
  });
  const { departmentId } = await createDepartment(ctx.ownerPool, scope);
  const { costCenterId } = await createCostCenter(ctx.ownerPool, scope);
  const tag = randomUUID().slice(0, 8);

  return inBuilderTx(ctx, scope, async (client) => {
    const dateResult = await client.query<{ today: string }>(
      `SELECT (now() AT TIME ZONE 'Asia/Kathmandu')::date::text AS today`,
    );
    const today = dateResult.rows[0]!.today;
    const { label: fiscalYear } = fiscalYearFor(today);
    const range = bsYearRange(fiscalYear);

    const fiscalYearRow = await client.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, organization_id, label) DO NOTHING
       RETURNING id`,
      [scope.tenantId, scope.organizationId, fiscalYear, range.start, range.end, ctx.userA],
    );
    const existingFiscalYear = fiscalYearRow.rows[0]
      ? fiscalYearRow.rows[0]
      : (
          await client.query<{ id: string }>(
            `SELECT id FROM app.fiscal_years
             WHERE tenant_id = $1 AND organization_id = $2 AND label = $3`,
            [scope.tenantId, scope.organizationId, fiscalYear],
          )
        ).rows[0];
    if (!existingFiscalYear)
      throw new Error(`cross-tenant: fiscal year ${fiscalYear} was not created`);

    for (const period of bsPeriodsOf(fiscalYear)) {
      await client.query(
        `INSERT INTO app.fiscal_periods
           (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (tenant_id, organization_id, fiscal_year_id, period_no) DO NOTHING`,
        [
          scope.tenantId,
          scope.organizationId,
          existingFiscalYear.id,
          period.periodNo,
          period.bsYear,
          period.bsMonth,
          period.name,
          period.start,
          period.end,
        ],
      );
    }
    await client.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by)
       VALUES ($1, $2, 'live', now(), $3)
       ON CONFLICT (tenant_id, organization_id) DO UPDATE
         SET state = 'live', opened_at = COALESCE(app.gl_books.opened_at, now()),
             opened_by = COALESCE(app.gl_books.opened_by, $3)`,
      [scope.tenantId, scope.organizationId, ctx.userA],
    );

    const department = departmentId;
    const costCenter = costCenterId;
    await client.query(
      `INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
       VALUES ($1, $2, $3, $4, 'approved', $5, $6)`,
      [
        vendorId,
        scope.tenantId,
        `Cross Tenant Advance Vendor ${tag}`,
        String(randomInt(100_000_000, 999_999_999)),
        recorder,
        ctx.userA,
      ],
    );
    await client.query(
      `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
       VALUES ($1, $2, $3, true)`,
      [scope.tenantId, scope.organizationId, vendorId],
    );
    const vendorBank = await client.query<{ id: string }>(
      `INSERT INTO app.vendor_bank_accounts
         (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4,
          status, proposed_by, proposed_via)
       VALUES ($1, $2, 'Probe Bank', 'Cross Tenant Advance Vendor', decode('00', 'hex'), $3, '4321',
          'proposed', $4, 'staff')
       RETURNING id`,
      [scope.tenantId, vendorId, `fp-${randomUUID()}`, recorder],
    );
    const companyBank = await client.query<{ id: string }>(
      `INSERT INTO app.company_bank_accounts
         (tenant_id, organization_id, name, bank_name, last4, currency, status)
       VALUES ($1, $2, $3, 'Probe Bank', 'CTP1', 'NPR', 'active')
       RETURNING id`,
      [scope.tenantId, scope.organizationId, `Cross tenant advance ${tag}`],
    );

    const purchaseRequest = await client.query<{ id: string }>(
      `INSERT INTO app.purchase_requests
         (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
          justification, required_by, budget_code, currency, estimated_total, fx_rate, estimated_total_npr, status)
       VALUES ($1, $2, $3, 'goods', $4, $5, $6, 'Cross tenant advance control', $7, $8, 'NPR',
          100.00, 1, 100.00, 'approved')
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `PR-CT-ADV-${tag}`,
        department,
        recorder,
        costCenter,
        today,
        `CT-ADV-${tag}`,
      ],
    );
    const purchaseOrder = await client.query<{ id: string }>(
      `INSERT INTO app.purchase_orders
         (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id,
          currency, status, payment_terms_days, advance_percent, approved_total, fx_rate, approved_total_npr,
          approved_band, current_version, issued_at, issued_by, created_by)
       VALUES ($1, $2, $3, 1, $4, $5, $6, 'NPR', 'issued', 30, 20, 100.00, 1, 100.00,
          'base', 1, now(), $7, $7)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `PO-CT-ADV-${tag}`,
        fiscalYear,
        purchaseRequest.rows[0]!.id,
        vendorId,
        recorder,
      ],
    );
    const paymentRequest = await client.query<{ id: string }>(
      `INSERT INTO app.payment_requests
         (tenant_id, organization_id, vendor_id, payment_type, purchase_order_id, currency, total_amount,
          from_bank_account_id, vendor_bank_account_id, bank_last4, status, requested_by)
       VALUES ($1, $2, $3, 'advance', $4, 'NPR', 20.00, $5, $6, '4321', 'paid', $7)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        vendorId,
        purchaseOrder.rows[0]!.id,
        companyBank.rows[0]!.id,
        vendorBank.rows[0]!.id,
        recorder,
      ],
    );
    const payoutSequence = await client.query<{ seq: number }>(
      `SELECT COALESCE(MAX(seq), 0)::integer + 1 AS seq
       FROM app.payouts WHERE tenant_id = $1 AND organization_id = $2 AND fiscal_year = $3`,
      [scope.tenantId, scope.organizationId, fiscalYear],
    );
    const payout = await client.query<{ id: string }>(
      `INSERT INTO app.payouts
         (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id,
          method, from_bank_account_id, payee_bank_last4, currency, amount, paid_on, bank_reference,
          status, recorded_by)
       VALUES ($1, $2, 'vendor', $3, $4, 'bank_transfer', $5, '4321', 'NPR', 20.00,
          $6, $7, 'recorded', $8)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        vendorId,
        paymentRequest.rows[0]!.id,
        companyBank.rows[0]!.id,
        today,
        `CT-ADV-${tag}`,
        recorder,
      ],
    );
    const payoutId = payout.rows[0]!.id;
    await client.query(
      `INSERT INTO app.payout_lines
         (tenant_id, organization_id, payout_id, line_no, source_kind, payment_request_line_id, open_item_id, amount)
       VALUES ($1, $2, $3, 1, 'advance', NULL, NULL, 20.00)`,
      [scope.tenantId, scope.organizationId, payoutId],
    );
    await client.query(
      `UPDATE app.payouts
       SET status = 'confirmed', number = $3, seq = $4, fiscal_year = $5,
           confirmed_by = $6, confirmed_at = now(), fx_rate = 1, amount_npr = 20.00
       WHERE tenant_id = $1 AND organization_id = $2 AND id = $7`,
      [
        scope.tenantId,
        scope.organizationId,
        `PV-CT-ADV-${tag}`,
        payoutSequence.rows[0]!.seq,
        fiscalYear,
        ctx.userA,
        payoutId,
      ],
    );
    const advanceItem = await client.query<{ id: string }>(
      `INSERT INTO app.open_items
         (tenant_id, organization_id, side, direction, vendor_party_id, source_type, source_id,
          currency, amount, amount_npr, fx_rate, document_date, created_by)
       VALUES ($1, $2, 'payable', 'debit', $3, 'vendor_payment', $4, 'NPR', 20.00, 20.00, 1, $5, $6)
       RETURNING id`,
      [scope.tenantId, scope.organizationId, vendorId, payoutId, today, recorder],
    );

    const billDocument = await client.query<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
       VALUES ($1, $2, 'vendor_bill_intake', $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, vendorId],
    );
    const bill = await client.query<{ id: string }>(
      `INSERT INTO app.vendor_bills
         (tenant_id, organization_id, number, vendor_id, vendor_invoice_no, invoice_date, fiscal_year,
          currency, document_id, status, match_status, net_total, vat_total, tds_total, payable_total,
          fx_rate, payable_total_npr, entered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', $8, 'approved', 'not_required', 20.00, 0, 0, 20.00,
          1, 20.00, $9)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `BILL-CT-ADV-${tag}`,
        vendorId,
        `INV-CT-ADV-${tag}`,
        today,
        fiscalYear,
        billDocument.rows[0]!.id,
        recorder,
      ],
    );
    await client.query(
      `INSERT INTO app.open_items
         (id, tenant_id, organization_id, side, direction, vendor_party_id, source_type, source_id,
          currency, amount, amount_npr, fx_rate, document_date, created_by)
       VALUES ($1, $2, $3, 'payable', 'credit', $4, 'vendor_bill', $5, 'NPR', 20.00, 20.00, 1, $6, $7)`,
      [
        BILL_OPEN_ITEM_ID,
        scope.tenantId,
        scope.organizationId,
        vendorId,
        bill.rows[0]!.id,
        today,
        recorder,
      ],
    );
    return { openItemId: advanceItem.rows[0]!.id };
  });
}

let fixture: Promise<Readonly<Record<string, string>>> | undefined;

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payables/vendor-advances'],
    controlRoute: 'POST /v1/payables/vendor-advances/:openItemId/apply',
    build: (ctx) => (fixture ??= buildAdvance(ctx)),
    bodies: {
      'POST /v1/payables/vendor-advances/:openItemId/apply': {
        billOpenItemId: BILL_OPEN_ITEM_ID,
        amount: '1.00',
      },
    },
  },
];
