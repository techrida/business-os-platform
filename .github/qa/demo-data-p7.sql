-- P7 demo fixtures for the QA browser specs. Applied by .github/actions/qa-fixtures after demo-data.sql, twice in a
-- row: every statement must be safe to run again on the same data (insert only what is missing, never delete).
-- One section per lane, in this order. Add your rows inside your lane's section and set bos.actor_id first.
BEGIN;
SELECT set_config('bos.tenant_id', o.tenant_id::text, true), set_config('bos.organization_id', o.id::text, true),
       set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'p7-qa-fixture-platform', true),
       set_config('bos.correlation_id', 'p7-demo-data', true), set_config('bos.ip', '', true), set_config('bos.user_agent', '', true)
  FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';

-- platform
-- Sample row that proves this file runs: an inactive cost centre no screen offers in a picker.
INSERT INTO app.cost_centers (tenant_id, organization_id, code, name, active)
  SELECT o.tenant_id, o.id, 'ZZ-QA-P7', 'ZZ QA P7 sample', false FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.cost_centers c WHERE c.organization_id = o.id AND c.code = 'ZZ-QA-P7');

-- people

-- finance
-- F13: an issued order with a 20% advance share for the vendor-advance browser journey. IDs and numbers are scoped
-- to F13; the fixture runs repeatedly and only fills its missing rows.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-f13-vendor-advance', true);
DO $f13$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_vendor uuid; v_vat uuid;
  v_pr uuid := 'f1300000-0000-4000-8000-000000000001';
  v_pr_line uuid := 'f1300000-0000-4000-8000-000000000002';
  v_pr_line_2 uuid := 'f1300000-0000-4000-8000-000000000004';
  v_pr_line_3 uuid := 'f1300000-0000-4000-8000-000000000005';
  v_po uuid := 'f1300000-0000-4000-8000-000000000003';
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT v.id INTO v_vendor FROM app.vendors v WHERE v.tenant_id = v_tenant AND v.status = 'approved'
     AND EXISTS (SELECT 1 FROM app.parties p WHERE p.id = v.id AND p.code = 'VEND-DEV');
  SELECT id INTO v_vat FROM app.tax_codes WHERE tenant_id = v_tenant AND code = 'VAT13';
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL OR v_vendor IS NULL OR v_vat IS NULL THEN
    RAISE NOTICE 'F13 fixture skipped: seed rows missing (org %, department %, cost centre %, procurement user %, vendor %, VAT %)', v_org, v_dept, v_cc, v_proc, v_vendor, v_vat;
    RETURN;
  END IF;

  INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id,
      cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: vendor advance', '2030-12-01', 'QA-F13', 'NPR')
    ON CONFLICT DO NOTHING;
  INSERT INTO app.purchase_request_lines (id, tenant_id, organization_id, purchase_request_id, line_no, description,
      uom, quantity, estimated_unit_price, estimated_amount)
    SELECT v_pr_line, v_tenant, v_org, v_pr, 1, 'Advance billable goods', 'pcs', 1, 9999.99, 9999.99
    WHERE NOT EXISTS (SELECT 1 FROM app.purchase_request_lines WHERE id = v_pr_line);
  INSERT INTO app.purchase_request_lines (id, tenant_id, organization_id, purchase_request_id, line_no, description,
      uom, quantity, estimated_unit_price, estimated_amount)
    SELECT v_pr_line_2, v_tenant, v_org, v_pr, 2, 'Advance billable goods', 'pcs', 1, 7699.12, 7699.12
    WHERE NOT EXISTS (SELECT 1 FROM app.purchase_request_lines WHERE id = v_pr_line_2);
  INSERT INTO app.purchase_request_lines (id, tenant_id, organization_id, purchase_request_id, line_no, description,
      uom, quantity, estimated_unit_price, estimated_amount)
    SELECT v_pr_line_3, v_tenant, v_org, v_pr, 3, 'Remaining order goods', 'pcs', 1, 70796.46, 70796.46
    WHERE NOT EXISTS (SELECT 1 FROM app.purchase_request_lines WHERE id = v_pr_line_3);
  UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 88495.57,
      estimated_total_npr = 88495.57, number = 'PR-QA-P7-F13-ADV'
    WHERE id = v_pr AND organization_id = v_org;

  INSERT INTO app.purchase_orders (id, tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id,
      vendor_id, currency, status, payment_terms_days, advance_percent, approved_total, fx_rate, approved_total_npr,
      approved_band, current_version, issued_at, issued_by, created_by)
    SELECT v_po, v_tenant, v_org, 'PO-QA-P7-F13-ADV',
      (SELECT COALESCE(max(number_seq), 0) + 1 FROM app.purchase_orders WHERE organization_id = v_org AND fiscal_year = '2082/83'),
      '2082/83', v_pr, v_vendor, 'NPR', 'issued', 30, 20, 100000, 1, 100000, 'base', 1, now(), v_proc, v_proc
    WHERE NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-P7-F13-ADV')
    ON CONFLICT DO NOTHING;
  INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no,
      pr_line_id, kind, description, uom, ordered_quantity, cancelled_quantity, unit_price, tax_code_id, gross,
      tax_amount, line_total, requires_serials)
    SELECT v_tenant, v_org, v_po, v_pr, lines.line_no, lines.pr_line_id, 'goods', lines.description, 'pcs', 1, 0,
      lines.unit_price, v_vat, lines.gross, lines.tax_amount, lines.line_total, false
    FROM (VALUES
      (1, v_pr_line, 'Advance billable goods', 9999.99::numeric, 9999.99::numeric, 1300.00::numeric, 11299.99::numeric),
      (2, v_pr_line_2, 'Advance billable goods', 7699.12::numeric, 7699.12::numeric, 1000.89::numeric, 8700.01::numeric),
      (3, v_pr_line_3, 'Remaining order goods', 70796.46::numeric, 70796.46::numeric, 9203.54::numeric, 80000.00::numeric)
    ) AS lines(line_no, pr_line_id, description, unit_price, gross, tax_amount, line_total)
    WHERE EXISTS (SELECT 1 FROM app.purchase_orders WHERE id = v_po AND organization_id = v_org)
    ON CONFLICT DO NOTHING;
END
$f13$;

-- supply
-- S02: vendor emails on for the demo company, so the QA browser spec rfq-invite-email sees the invitation email.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-vendor-emails', true);
INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
  SELECT o.tenant_id, o.id, 'outbound.vendor_emails', 1, 'true'::jsonb
    FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.settings s WHERE s.organization_id = o.id AND s.key = 'outbound.vendor_emails');
-- S02: rfq-invite-email's own department-approved request PR-QA-S02 (opening an RFQ uses a request up, so it shares
-- none with the p4 specs; export-ids.sh exports it as BOS_E2E_S02_RFQ_PR_ID), and a primary contact with an email for
-- the vendor it invites, Dev Vendor Co (VEND-DEV), so the email has someone to go to even before the vendor's portal
-- user first signs in. Fictional data; the contact has a job-hint pun name.
DO $s02$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_vendor uuid; v_pr uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT v.id INTO v_vendor FROM app.vendors v WHERE v.tenant_id = v_tenant AND v.status = 'approved'
     AND EXISTS (SELECT 1 FROM app.parties p WHERE p.id = v.id AND p.code = 'VEND-DEV');
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL OR v_vendor IS NULL THEN
    RAISE NOTICE 'S02 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %, vendor %)', v_org, v_dept, v_cc, v_proc, v_vendor;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S02') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: monitors for the vendor email spec', '2030-12-01', 'QA-S02', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount)
    VALUES (v_tenant, v_org, v_pr, 1, 'Monitor', 'pcs', 2, 12000, 24000);
    -- Lines first: an approved request's lines are frozen.
    UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 24000, estimated_total_npr = 24000, number = 'PR-QA-S02'
     WHERE id = v_pr;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.vendor_contacts c WHERE c.tenant_id = v_tenant AND c.vendor_id = v_vendor AND c.is_primary) THEN
    INSERT INTO app.vendor_contacts (tenant_id, vendor_id, full_name, email_norm, country, title, is_primary)
    VALUES (v_tenant, v_vendor, 'Penny Quote', 'penny.quote@devvendor.test', 'NP', 'Sales', true);
  ELSIF NOT EXISTS (SELECT 1 FROM app.vendor_contacts c WHERE c.tenant_id = v_tenant AND c.vendor_id = v_vendor AND c.is_primary AND c.email_norm IS NOT NULL) THEN
    RAISE NOTICE 'S02 fixture: Dev Vendor Co already has a primary contact without an email; left as it is';
  END IF;
END
$s02$;
-- S04: po-terms-amend-twice's own draft order PO-QA-P7-S04, a copy of PO-QA-1 (same request, vendor, currency, terms,
-- totals, rate and band; no RFQ or quotation link) with copies of its lines. The spec issues it once and lowers its
-- price by 1.00 on each amendment, so it runs again on the same stack. PO-QA-1 itself is never changed.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-supply', true);
INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, rfq_id,
                                 vendor_quotation_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
                                 approved_total_npr, approved_band, created_by)
  SELECT po.tenant_id, po.organization_id, 'PO-QA-P7-S04',
         (SELECT max(o.number_seq) + 1 FROM app.purchase_orders o
           WHERE o.organization_id = po.organization_id AND o.fiscal_year = po.fiscal_year),
         po.fiscal_year, po.purchase_request_id, NULL, NULL, po.vendor_id, po.currency, po.payment_terms_days,
         po.approved_total, po.fx_rate, po.approved_total_npr, po.approved_band, po.created_by
    FROM app.purchase_orders po
   WHERE po.number = 'PO-QA-1'
     AND NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE number = 'PO-QA-P7-S04');
INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id,
                                      kind, description, uom, ordered_quantity, cancelled_quantity, unit_price, tax_code_id,
                                      gross, tax_amount, line_total, requires_serials)
  SELECT l.tenant_id, l.organization_id, np.id, l.purchase_request_id, l.line_no, l.pr_line_id, l.kind, l.description,
         l.uom, l.ordered_quantity, 0, l.unit_price, l.tax_code_id, l.gross, l.tax_amount, l.line_total, l.requires_serials
    FROM app.purchase_order_lines l
    JOIN app.purchase_orders src ON src.id = l.purchase_order_id AND src.number = 'PO-QA-1'
    JOIN app.purchase_orders np ON np.organization_id = src.organization_id AND np.number = 'PO-QA-P7-S04'
   WHERE NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = np.id);

-- S06: bill-variance-exception's own draft order PO-QA-P7-S06, a copy of PO-QA-1 (same request, vendor, currency, terms,
-- totals, rate and band; no RFQ or quotation link) with copies of its lines. The spec issues it once and bills it with no
-- receipt, so the bill is a quantity variance. PO-QA-1 itself is never changed.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-supply', true);
INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, rfq_id,
                                 vendor_quotation_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate,
                                 approved_total_npr, approved_band, created_by)
  SELECT po.tenant_id, po.organization_id, 'PO-QA-P7-S06',
         (SELECT max(o.number_seq) + 1 FROM app.purchase_orders o
           WHERE o.organization_id = po.organization_id AND o.fiscal_year = po.fiscal_year),
         po.fiscal_year, po.purchase_request_id, NULL, NULL, po.vendor_id, po.currency, po.payment_terms_days,
         po.approved_total, po.fx_rate, po.approved_total_npr, po.approved_band, po.created_by
    FROM app.purchase_orders po
   WHERE po.number = 'PO-QA-1'
     AND NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE number = 'PO-QA-P7-S06');
INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id,
                                      kind, description, uom, ordered_quantity, cancelled_quantity, unit_price, tax_code_id,
                                      gross, tax_amount, line_total, requires_serials)
  SELECT l.tenant_id, l.organization_id, np.id, l.purchase_request_id, l.line_no, l.pr_line_id, l.kind, l.description,
         l.uom, l.ordered_quantity, 0, l.unit_price, l.tax_code_id, l.gross, l.tax_amount, l.line_total, l.requires_serials
    FROM app.purchase_order_lines l
    JOIN app.purchase_orders src ON src.id = l.purchase_order_id AND src.number = 'PO-QA-1'
    JOIN app.purchase_orders np ON np.organization_id = src.organization_id AND np.number = 'PO-QA-P7-S06'
   WHERE NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = np.id);

-- S03: rfq-files-revisions' own department-approved request PR-QA-S03 (opening an RFQ uses a request up, so it shares
-- none with the p4 or S02 specs; export-ids.sh exports it as BOS_E2E_S03_RFQ_PR_ID). The spec invites Dev Vendor Co.
DO $s03$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_pr uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL THEN
    RAISE NOTICE 'S03 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %)', v_org, v_dept, v_cc, v_proc;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S03') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: chairs for the RFQ files and revisions spec', '2030-12-01', 'QA-S03', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount)
    VALUES (v_tenant, v_org, v_pr, 1, 'Office chair', 'pcs', 1, 12500, 12500);
    -- Lines first: an approved request's lines are frozen.
    UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 12500, estimated_total_npr = 12500, number = 'PR-QA-S03'
     WHERE id = v_pr;
  END IF;
END
$s03$;

-- S26: receipt-to-stock's own catalogue items, three draft goods orders and an extra one-line order for the duplicate-
-- serial refusal. The main order receives its full router quantity, so the separate order leaves room for that refusal.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-s26', true);
DO $s26$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_vendor uuid; v_vat uuid;
  v_unit uuid; v_category uuid; v_cable uuid; v_router uuid; v_paste uuid; v_fiscal_year text;
  v_pr uuid; v_pr_t uuid; v_pr_dup uuid; v_po uuid; v_po_t uuid; v_po_dup uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT v.id INTO v_vendor FROM app.vendors v WHERE v.tenant_id = v_tenant AND v.status = 'approved'
     AND EXISTS (SELECT 1 FROM app.parties p WHERE p.id = v.id AND p.code = 'VEND-DEV');
  SELECT id INTO v_vat FROM app.tax_codes WHERE tenant_id = v_tenant AND code = 'VAT13';
  SELECT id INTO v_unit FROM app.sales_units WHERE tenant_id = v_tenant ORDER BY code LIMIT 1;
  SELECT po.fiscal_year INTO v_fiscal_year FROM app.purchase_orders po WHERE po.organization_id = v_org AND po.number = 'PO-QA-1';
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL OR v_vendor IS NULL OR v_vat IS NULL OR v_unit IS NULL OR v_fiscal_year IS NULL THEN
    RAISE NOTICE 'S26 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %, vendor %, VAT %, sales unit %, fiscal year %)', v_org, v_dept, v_cc, v_proc, v_vendor, v_vat, v_unit, v_fiscal_year;
    RETURN;
  END IF;

  INSERT INTO app.catalog_categories (tenant_id, code, name)
  SELECT v_tenant, 'QA-S26', 'QA S26 stock'
   WHERE NOT EXISTS (SELECT 1 FROM app.catalog_categories WHERE tenant_id = v_tenant AND code = 'QA-S26');
  SELECT id INTO v_category FROM app.catalog_categories WHERE tenant_id = v_tenant AND code = 'QA-S26';
  INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
  SELECT v_tenant, i.code, i.name, i.item_type, i.tracking, v_unit, v_category
    FROM (VALUES ('QA-S26-CABLE', 'QA S26 cable', 'stock', 'none'),
                 ('QA-S26-ROUTER', 'QA S26 router', 'stock', 'serial'),
                 ('QA-S26-PASTE', 'QA S26 thermal paste', 'stock', 'batch')) AS i(code, name, item_type, tracking)
   WHERE NOT EXISTS (SELECT 1 FROM app.catalog_items c WHERE c.tenant_id = v_tenant AND c.code = i.code);
  SELECT id INTO v_cable FROM app.catalog_items WHERE tenant_id = v_tenant AND code = 'QA-S26-CABLE';
  SELECT id INTO v_router FROM app.catalog_items WHERE tenant_id = v_tenant AND code = 'QA-S26-ROUTER';
  SELECT id INTO v_paste FROM app.catalog_items WHERE tenant_id = v_tenant AND code = 'QA-S26-PASTE';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: goods receipt stock checks', '2030-12-01', 'QA-S26', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount, item_id)
    VALUES (v_tenant, v_org, v_pr, 1, 'Cable', 'pcs', 10, 100, 1000, v_cable),
           (v_tenant, v_org, v_pr, 2, 'Router', 'pcs', 2, 5000, 10000, v_router),
           (v_tenant, v_org, v_pr, 3, 'Thermal paste', 'pcs', 4, 250, 1000, v_paste);
    -- Lines first: an approved request's lines are frozen.
    UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 12000, estimated_total_npr = 12000, number = 'PR-QA-S26'
     WHERE id = v_pr;
  END IF;
  SELECT id INTO v_pr FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26-T') THEN
    v_pr_t := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr_t, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: receipt confirmation timing', '2030-12-01', 'QA-S26-T', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount, item_id)
    VALUES (v_tenant, v_org, v_pr_t, 1, 'Cable', 'pcs', 100, 100, 10000, v_cable);
    UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 10000, estimated_total_npr = 10000, number = 'PR-QA-S26-T'
     WHERE id = v_pr_t;
  END IF;
  SELECT id INTO v_pr_t FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26-T';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26-D') THEN
    v_pr_dup := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr_dup, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: duplicate serial refusal', '2030-12-01', 'QA-S26-D', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount, item_id)
    VALUES (v_tenant, v_org, v_pr_dup, 1, 'Router', 'pcs', 1, 5000, 5000, v_router);
    UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 5000, estimated_total_npr = 5000, number = 'PR-QA-S26-D'
     WHERE id = v_pr_dup;
  END IF;
  SELECT id INTO v_pr_dup FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S26-D';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26') THEN
    INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, created_by)
    VALUES (v_tenant, v_org, 'PO-QA-S26', 900026, v_fiscal_year, v_pr, v_vendor, 'NPR', 30, 13560, 1, 13560, 'base', v_proc);
  END IF;
  SELECT id INTO v_po FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26';
  INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
  SELECT v_tenant, v_org, v_po, v_pr, l.line_no, l.id, 'goods', l.description, l.uom, l.quantity, l.estimated_unit_price, v_vat,
         round(l.quantity * l.estimated_unit_price, 2), round(l.quantity * l.estimated_unit_price * 0.13, 2),
         round(l.quantity * l.estimated_unit_price * 1.13, 2), l.item_id = v_router, l.item_id
    FROM app.purchase_request_lines l
   WHERE l.purchase_request_id = v_pr
     AND NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = v_po AND x.line_no = l.line_no);

  IF NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26-T') THEN
    INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, created_by)
    VALUES (v_tenant, v_org, 'PO-QA-S26-T', 900027, v_fiscal_year, v_pr_t, v_vendor, 'NPR', 30, 11300, 1, 11300, 'base', v_proc);
  END IF;
  SELECT id INTO v_po_t FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26-T';
  INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
  SELECT v_tenant, v_org, v_po_t, v_pr_t, l.line_no, l.id, 'goods', l.description, l.uom, l.quantity, l.estimated_unit_price, v_vat,
         round(l.quantity * l.estimated_unit_price, 2), round(l.quantity * l.estimated_unit_price * 0.13, 2),
         round(l.quantity * l.estimated_unit_price * 1.13, 2), false, l.item_id
    FROM app.purchase_request_lines l
   WHERE l.purchase_request_id = v_pr_t
     AND NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = v_po_t AND x.line_no = l.line_no);

  IF NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26-D') THEN
    INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, created_by)
    VALUES (v_tenant, v_org, 'PO-QA-S26-D', 900028, v_fiscal_year, v_pr_dup, v_vendor, 'NPR', 30, 5650, 1, 5650, 'base', v_proc);
  END IF;
  SELECT id INTO v_po_dup FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S26-D';
  INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
  SELECT v_tenant, v_org, v_po_dup, v_pr_dup, l.line_no, l.id, 'goods', l.description, l.uom, l.quantity, l.estimated_unit_price, v_vat,
         round(l.quantity * l.estimated_unit_price, 2), round(l.quantity * l.estimated_unit_price * 0.13, 2),
         round(l.quantity * l.estimated_unit_price * 1.13, 2), true, l.item_id
    FROM app.purchase_request_lines l
   WHERE l.purchase_request_id = v_pr_dup
     AND NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = v_po_dup AND x.line_no = l.line_no);
END
$s26$;

-- S29: two confirmed delivery orders: one waits for an unpaid advance and one has no advance; both use the S26 cable.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-s29', true);
DO $s29$
DECLARE
  v_tenant uuid; v_org uuid; v_staff uuid; v_customer uuid; v_tax uuid; v_unit uuid; v_cable uuid;
  v_opportunity uuid; v_quote uuid; v_version uuid; v_order uuid; v_seq bigint;
  v_number text; v_has_advance boolean; v_existing uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org
    FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_staff FROM app.users
    WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT c.id INTO v_customer
    FROM app.customers c JOIN app.parties p ON p.tenant_id = c.tenant_id AND p.id = c.id
   WHERE c.tenant_id = v_tenant ORDER BY p.name, p.code, c.id LIMIT 1;
  SELECT id INTO v_tax FROM app.tax_codes WHERE tenant_id = v_tenant AND code = 'VAT13';
  SELECT id INTO v_unit FROM app.sales_units WHERE tenant_id = v_tenant AND code = 'pcs';
  SELECT id INTO v_cable FROM app.catalog_items WHERE tenant_id = v_tenant AND code = 'QA-S26-CABLE';
  IF v_org IS NULL OR v_staff IS NULL OR v_customer IS NULL OR v_tax IS NULL OR v_unit IS NULL OR v_cable IS NULL THEN
    RAISE NOTICE 'S29 fixture skipped: seed rows missing (org %, staff %, customer %, VAT %, unit %, S26 cable %)',
      v_org, v_staff, v_customer, v_tax, v_unit, v_cable;
    RETURN;
  END IF;

  SELECT id INTO v_opportunity FROM app.opportunities
   WHERE organization_id = v_org AND number = 'DEAL-QA-S29';
  IF v_opportunity IS NULL THEN
    INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage)
    VALUES (v_tenant, v_org, 'DEAL-QA-S29', 'QA delivery dispatch', v_customer, v_staff, 'qualified')
    RETURNING id INTO v_opportunity;
  END IF;

  FOREACH v_number IN ARRAY ARRAY['SO-QA-S29', 'SO-QA-S29-T'] LOOP
    v_existing := NULL;
    SELECT id INTO v_existing FROM app.sales_orders WHERE organization_id = v_org AND number = v_number;
    IF v_existing IS NOT NULL THEN CONTINUE; END IF;
    v_has_advance := v_number = 'SO-QA-S29';
    v_quote := gen_random_uuid();
    v_version := gen_random_uuid();
    INSERT INTO app.quotations (id, tenant_id, organization_id, supply_type, number, customer_party_id, opportunity_id, owner_user_id)
    VALUES (v_quote, v_tenant, v_org, 'goods', 'QT-' || v_number, v_customer, v_opportunity, v_staff);
    INSERT INTO app.quotation_versions (id, tenant_id, organization_id, quotation_id, revision_no, currency,
      issue_date, valid_until, subtotal, taxable_amount, tax_amount, total, fx_rate, amount_npr, npr_taxable_amount)
    VALUES (v_version, v_tenant, v_org, v_quote, 1, 'NPR', '2026-12-01', '2027-01-01',
      100000, 100000, 0, 100000, 1, 100000, 100000);
    UPDATE app.quotations SET current_version_id = v_version WHERE id = v_quote;

    SELECT COALESCE(max(seq), 0) + 1 INTO v_seq FROM app.sales_orders
     WHERE tenant_id = v_tenant AND organization_id = v_org AND fiscal_year = '2083/84';
    INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id,
      supply_type, status, currency, subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr,
      credit_days, created_by)
    VALUES (v_tenant, v_org, v_customer, v_quote, v_version, 'goods', 'draft', 'NPR', 100000, 0, 100000, 0,
      100000, 1, 100000, 0, v_staff)
    RETURNING id INTO v_order;
    INSERT INTO app.sales_order_lines (tenant_id, organization_id, sales_order_id, line_no, description,
      supply_kind, uom, quantity, unit_price, tax_code_id, gross, discount_alloc, taxable, catalog_item_id)
    VALUES (v_tenant, v_org, v_order, 1, 'QA S29 cable dispatch', 'goods', 'pcs', 1000, 100, v_tax,
      100000, 0, 100000, v_cable);
    UPDATE app.sales_orders SET status = 'confirmed', number = v_number, seq = v_seq, fiscal_year = '2083/84',
      confirmed_at = now(), confirmed_by = v_staff, version = version + 1 WHERE id = v_order;

    IF v_has_advance THEN
      INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, trigger,
        percent, amount, amount_npr, status)
      VALUES (v_tenant, v_org, v_order, 1, 'Advance', 'advance', 50, 50000, 50000, 'billable'),
             (v_tenant, v_org, v_order, 2, 'On delivery', 'delivery', 50, 50000, 50000, 'planned');
    ELSE
      INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, trigger,
        percent, amount, amount_npr, status)
      VALUES (v_tenant, v_org, v_order, 1, 'On delivery', 'delivery', 100, 100000, 100000, 'planned');
    END IF;
  END LOOP;
END
$s29$;

-- S35: vendor-return's own catalogue item, approved request and draft goods order PO-QA-S35 (one cable line, 100000
-- at 100) so the browser spec can receive two, return one, receive a replacement and settle.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-s35', true);
DO $s35$
DECLARE
  v_tenant uuid; v_org uuid; v_dept uuid; v_cc uuid; v_proc uuid; v_vendor uuid; v_vat uuid;
  v_unit uuid; v_category uuid; v_cable uuid; v_fiscal_year text; v_pr uuid; v_po uuid;
BEGIN
  SELECT o.tenant_id, o.id INTO v_tenant, v_org FROM app.organizations o WHERE o.legal_name = 'Techrida Pvt. Ltd.';
  SELECT id INTO v_dept FROM app.departments WHERE organization_id = v_org AND status = 'active' AND lower(btrim(name)) = 'operations';
  SELECT id INTO v_cc FROM app.cost_centers WHERE organization_id = v_org AND code = 'OPERATIONS';
  SELECT id INTO v_proc FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'procurement@dev.bos.test';
  SELECT v.id INTO v_vendor FROM app.vendors v WHERE v.tenant_id = v_tenant AND v.status = 'approved'
     AND EXISTS (SELECT 1 FROM app.parties p WHERE p.id = v.id AND p.code = 'VEND-DEV');
  SELECT id INTO v_vat FROM app.tax_codes WHERE tenant_id = v_tenant AND code = 'VAT13';
  SELECT id INTO v_unit FROM app.sales_units WHERE tenant_id = v_tenant ORDER BY code LIMIT 1;
  SELECT po.fiscal_year INTO v_fiscal_year FROM app.purchase_orders po WHERE po.organization_id = v_org AND po.number = 'PO-QA-1';
  IF v_org IS NULL OR v_dept IS NULL OR v_cc IS NULL OR v_proc IS NULL OR v_vendor IS NULL OR v_vat IS NULL OR v_unit IS NULL OR v_fiscal_year IS NULL THEN
    RAISE NOTICE 'S35 fixture skipped: seed rows missing (org %, dept %, cost centre %, procurement user %, vendor %, VAT %, sales unit %, fiscal year %)',
      v_org, v_dept, v_cc, v_proc, v_vendor, v_vat, v_unit, v_fiscal_year;
    RETURN;
  END IF;

  INSERT INTO app.catalog_categories (tenant_id, code, name)
  SELECT v_tenant, 'QA-S35', 'QA S35 stock'
   WHERE NOT EXISTS (SELECT 1 FROM app.catalog_categories WHERE tenant_id = v_tenant AND code = 'QA-S35');
  SELECT id INTO v_category FROM app.catalog_categories WHERE tenant_id = v_tenant AND code = 'QA-S35';
  INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
  SELECT v_tenant, 'QA-S35-CABLE', 'QA S35 cable', 'stock', 'none', v_unit, v_category
   WHERE NOT EXISTS (SELECT 1 FROM app.catalog_items c WHERE c.tenant_id = v_tenant AND c.code = 'QA-S35-CABLE');
  SELECT id INTO v_cable FROM app.catalog_items WHERE tenant_id = v_tenant AND code = 'QA-S35-CABLE';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S35') THEN
    v_pr := gen_random_uuid();
    INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
    VALUES (v_pr, v_tenant, v_org, 'goods', v_dept, v_proc, v_cc, 'QA fixture: return goods to the vendor', '2030-12-01', 'QA-S35', 'NPR');
    INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no, description, uom, quantity, estimated_unit_price, estimated_amount, item_id)
    VALUES (v_tenant, v_org, v_pr, 1, 'QA S35 cable', 'pcs', 100000, 100, 10000000, v_cable);
    UPDATE app.purchase_requests SET status = 'approved', fx_rate = 1, estimated_total = 10000000, estimated_total_npr = 10000000, number = 'PR-QA-S35'
     WHERE id = v_pr;
  END IF;
  SELECT id INTO v_pr FROM app.purchase_requests WHERE organization_id = v_org AND number = 'PR-QA-S35';

  IF NOT EXISTS (SELECT 1 FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S35') THEN
    INSERT INTO app.purchase_orders (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band, created_by)
    VALUES (v_tenant, v_org, 'PO-QA-S35', 900035, v_fiscal_year, v_pr, v_vendor, 'NPR', 30, 11300000, 1, 11300000, 'base', v_proc);
  END IF;
  SELECT id INTO v_po FROM app.purchase_orders WHERE organization_id = v_org AND number = 'PO-QA-S35';
  INSERT INTO app.purchase_order_lines (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, pr_line_id, kind, description, uom, ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, requires_serials, item_id)
  SELECT v_tenant, v_org, v_po, v_pr, l.line_no, l.id, 'goods', l.description, l.uom, l.quantity, l.estimated_unit_price, v_vat,
         round(l.quantity * l.estimated_unit_price, 2), round(l.quantity * l.estimated_unit_price * 0.13, 2),
         round(l.quantity * l.estimated_unit_price * 1.13, 2), false, l.item_id
    FROM app.purchase_request_lines l
   WHERE l.purchase_request_id = v_pr
     AND NOT EXISTS (SELECT 1 FROM app.purchase_order_lines x WHERE x.purchase_order_id = v_po AND x.line_no = l.line_no);
END
$s35$;

-- commercial
-- C12: the demo company's default quotation template. 0866 gives one to every entity that exists when it runs; the QA
-- entities are made after migrate, so they get the same row here (c12-templates reads the current default first).
SELECT set_config('bos.actor_id', 'p7-qa-fixture-quotation-template', true);
INSERT INTO app.document_templates (tenant_id, organization_id, document_type, name, status, layout, blocks,
                                    signature_block, is_default, published_at)
  SELECT o.tenant_id, o.id, 'quotation', 'Standard quotation', 'published', 'banded',
         '[{"key":"intro","title":"","body":"","shown":false},{"key":"line_table","title":"Items","body":"","shown":true},{"key":"totals","title":"Totals","body":"","shown":true},{"key":"scope","title":"Scope","body":"{{quotation.scope}}","shown":true},{"key":"assumptions","title":"Assumptions","body":"{{quotation.assumptions}}","shown":true},{"key":"exclusions","title":"Exclusions","body":"{{quotation.exclusions}}","shown":true},{"key":"delivery_timeline","title":"Delivery timeline","body":"{{quotation.delivery_timeline}}","shown":true},{"key":"terms_conditions","title":"Terms and conditions","body":"{{quotation.terms_and_conditions}}","shown":true},{"key":"payment_schedule","title":"Payment schedule","body":"","shown":true},{"key":"payment_terms","title":"Payment terms","body":"","shown":true},{"key":"signature","title":"Signature","body":"","shown":false}]'::jsonb,
         '{"companySignatoryLabel":"Authorised signatory","customerAcceptanceLabel":"Accepted by the customer","showDate":false,"showStamp":false}'::jsonb,
         true, now()
    FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.document_templates t
                      WHERE t.organization_id = o.id AND t.document_type = 'quotation' AND t.is_default);

-- C16: one approved NDA contract of Dev Customer Co for the in-app signing browser check, with the signing switch on,
-- Dev Management as the named signatory and a published contract template whose wording is confirmed.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-c16-signing', true);
INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
  SELECT o.tenant_id, o.id, 'outbound.contract_signing', 1, 'true'::jsonb FROM app.organizations o
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.settings s WHERE s.organization_id = o.id AND s.key = 'outbound.contract_signing');
INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
  SELECT o.tenant_id, o.id, 'contracts.signatories', 1, jsonb_build_array(u.id::text) FROM app.organizations o
    JOIN app.users u ON u.tenant_id = o.tenant_id AND lower(u.email) = 'management@dev.bos.test'
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.settings s WHERE s.organization_id = o.id AND s.key = 'contracts.signatories');
INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name, status, layout, blocks, signature_block, is_default, published_at, wording_confirmed_at, wording_confirmed_by)
  SELECT o.tenant_id, o.id, 'contract', 'nda', 'QA signing NDA', 'published', 'banded',
         '[{"key":"confidentiality","title":"Confidentiality","body":"Each party keeps the information it receives from the other party confidential.","shown":true}]'::jsonb,
         '{"companySignatoryLabel":"Authorised signatory","customerAcceptanceLabel":"Accepted by the customer","showDate":false,"showStamp":false}'::jsonb,
         false, now(), now(), u.id
    FROM app.organizations o
    JOIN app.users u ON u.tenant_id = o.tenant_id AND lower(u.email) = 'management@dev.bos.test'
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.document_templates t WHERE t.organization_id = o.id AND t.name = 'QA signing NDA');
INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id, title, owner_user_id, created_by)
  SELECT o.tenant_id, o.id, 'CON-QA-SIGN-1', 1, '2000/01', 'nda', p.id, 'QA signing NDA', u.id, u.id
    FROM app.organizations o
    JOIN app.parties p ON p.tenant_id = o.tenant_id AND p.code = 'CUST-DEV' AND p.kind = 'customer'
    JOIN app.users u ON u.tenant_id = o.tenant_id AND lower(u.email) = 'sales@dev.bos.test'
   WHERE o.legal_name = 'Techrida Pvt. Ltd.'
     AND NOT EXISTS (SELECT 1 FROM app.contracts c WHERE c.organization_id = o.id AND c.number = 'CON-QA-SIGN-1');
INSERT INTO app.contract_versions (tenant_id, organization_id, contract_id, version_no, status, template_id, template_snapshot, clauses, created_by)
  SELECT c.tenant_id, c.organization_id, c.id, 1, 'draft', t.id,
         jsonb_build_object('templateId', t.id::text, 'name', t.name, 'layout', t.layout, 'blocks', t.blocks, 'signatureBlock', t.signature_block, 'takenAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
         '[{"key":"confidentiality","title":"Confidentiality","body":"Each party keeps the information it receives from the other party confidential."}]'::jsonb,
         c.created_by
    FROM app.contracts c
    JOIN app.document_templates t ON t.organization_id = c.organization_id AND t.name = 'QA signing NDA'
   WHERE c.number = 'CON-QA-SIGN-1'
     AND NOT EXISTS (SELECT 1 FROM app.contract_versions v WHERE v.contract_id = c.id);
UPDATE app.contracts c SET current_version_id = v.id
  FROM app.contract_versions v
 WHERE v.contract_id = c.id AND v.version_no = 1 AND c.number = 'CON-QA-SIGN-1' AND c.current_version_id IS NULL;
-- contract_versions_guard lets a version be created as draft only; draft -> approved is an allowed update. The render job
-- (C14) then renders it because its render_state is 'none'.
UPDATE app.contract_versions v SET status = 'approved', approved_at = now(), updated_at = now()
  FROM app.contracts c
 WHERE v.contract_id = c.id AND c.number = 'CON-QA-SIGN-1' AND v.status = 'draft';

-- C23: its own T&M order and two approved entries. P5's milestone order is untouched; the browser draft consumes
-- only these hours. Follow the same audited fixture transitions as the API e2e. Reapplying does not duplicate rows.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-time-invoice', true);
DO $c23$
DECLARE
  v_tenant uuid; v_org uuid; v_customer uuid; v_founder uuid; v_manager uuid; v_person uuid;
  v_tax uuid; v_opp uuid; v_quote uuid; v_revision uuid; v_order uuid; v_project uuid; v_entry uuid;
  v_rate app.employee_cost_rates%ROWTYPE;
  v_day date := (now() AT TIME ZONE 'Asia/Kathmandu')::date;
  v_hours numeric;
BEGIN
  SELECT tenant_id, id INTO v_tenant, v_org FROM app.organizations WHERE legal_name = 'Techrida Pvt. Ltd.';
  IF EXISTS (SELECT 1 FROM app.sales_orders WHERE organization_id = v_org AND number = 'SO-QA-C23') THEN RETURN; END IF;
  SELECT c.id INTO v_customer FROM app.customers c JOIN app.parties p ON p.tenant_id = c.tenant_id AND p.id = c.id WHERE c.tenant_id = v_tenant AND p.code = 'CUST-DEV';
  SELECT id INTO v_founder FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'founder@dev.bos.test';
  SELECT id INTO v_manager FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'management@dev.bos.test';
  SELECT id INTO v_person FROM app.users WHERE tenant_id = v_tenant AND lower(email) = 'employee2@dev.bos.test';
  SELECT id INTO v_tax FROM app.tax_codes WHERE tenant_id = v_tenant AND code = 'VAT13' AND effective_from <= v_day AND (effective_to IS NULL OR effective_to >= v_day) ORDER BY effective_from DESC LIMIT 1;
  IF v_org IS NULL OR v_customer IS NULL OR v_founder IS NULL OR v_manager IS NULL OR v_person IS NULL OR v_tax IS NULL THEN
    RAISE EXCEPTION 'C23 QA fixture prerequisites missing';
  END IF;
  INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id)
  VALUES (v_tenant, v_org, 'DEAL-QA-C23', 'QA T&M engagement', v_customer, v_founder) RETURNING id INTO v_opp;
  INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id, owner_user_id)
  VALUES (v_tenant, v_org, 'QT-QA-C23', v_customer, v_opp, v_founder) RETURNING id INTO v_quote;
  INSERT INTO app.quotation_versions (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until, billing_mode)
  VALUES (v_tenant, v_org, v_quote, 1, 'NPR', v_day, v_day + 30, 'time_material') RETURNING id INTO v_revision;
  INSERT INTO app.sales_orders (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency, subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days, billing_mode)
  VALUES (v_tenant, v_org, v_customer, v_quote, v_revision, 'NPR', 100000, 0, 100000, 13000, 113000, 1, 113000, 30, 'time_material') RETURNING id INTO v_order;
  INSERT INTO app.sales_order_tax_summary (tenant_id, organization_id, sales_order_id, tax_code_id, label, rate, base, tax)
  VALUES (v_tenant, v_org, v_order, v_tax, 'VAT 13%', 13, 100000, 13000);
  INSERT INTO app.billing_schedule_lines (tenant_id, organization_id, sales_order_id, seq, label, "trigger", amount, amount_npr, status)
  VALUES (v_tenant, v_org, v_order, 1, 'Unbilled time budget', 'time', 113000, 113000, 'planned');
  UPDATE app.sales_orders SET status = 'confirmed', number = 'SO-QA-C23', seq = 900023, fiscal_year = '2099/00', confirmed_at = now(), version = version + 1 WHERE id = v_order;
  INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id, manual_reason, sales_order_id)
  VALUES (v_tenant, v_org, 'PRJ-QA-C23', 'QA T&M implementation', 'manual', 'software', v_customer, v_manager, 'C23 browser fixture', v_order) RETURNING id INTO v_project;
  -- Match ProjectsLifecycleService's new-project invariants: the PM is on the team, the DTO contains all five
  -- closure items, and the work board has its default states. A bare project row fails the strict list contract.
  INSERT INTO app.project_team_members (tenant_id, organization_id, project_id, user_id, project_role)
  VALUES (v_tenant, v_org, v_project, v_manager, 'Project Manager'),
         (v_tenant, v_org, v_project, v_person, 'Engineer');
  INSERT INTO app.project_closure_checklists (tenant_id, organization_id, project_id, item, state)
  SELECT v_tenant, v_org, v_project, item, 'open'
    FROM unnest(ARRAY['deliverables_accepted', 'uat_signed_off', 'billing_complete', 'support_handover', 'profitability_reviewed']) AS items(item);
  INSERT INTO app.pm_states (tenant_id, organization_id, project_id, name, "group", color, sequence, is_default)
  VALUES (v_tenant, v_org, v_project, 'Backlog', 'backlog', '#A3A3A3', 65535, true),
         (v_tenant, v_org, v_project, 'Todo', 'unstarted', '#3A3A3A', 131070, false),
         (v_tenant, v_org, v_project, 'In Progress', 'started', '#F59E0B', 196605, false),
         (v_tenant, v_org, v_project, 'Done', 'completed', '#16A34A', 262140, false),
         (v_tenant, v_org, v_project, 'Cancelled', 'cancelled', '#DC2626', 327675, false);
  INSERT INTO app.project_billing_rates (tenant_id, organization_id, project_id, user_id, currency, hourly_rate, effective_from, created_by)
  VALUES (v_tenant, v_org, v_project, v_person, 'NPR', 1500, v_day, v_founder);
  SELECT * INTO v_rate FROM app.employee_cost_rates WHERE tenant_id = v_tenant AND organization_id = v_org AND user_id = v_person
    AND effective_from <= v_day AND (effective_to IS NULL OR effective_to >= v_day) ORDER BY effective_from DESC LIMIT 1;
  IF v_rate.id IS NULL THEN
    INSERT INTO app.employee_cost_rates (tenant_id, organization_id, user_id, effective_from, effective_to, currency, hourly_rate, billable_hourly_rate)
    VALUES (v_tenant, v_org, v_person, v_day, v_day, 'NPR', 500, 1000) RETURNING * INTO v_rate;
  END IF;
  FOREACH v_hours IN ARRAY ARRAY[1.25, 2.50] LOOP
    INSERT INTO app.timesheet_entries (tenant_id, organization_id, user_id, project_id, work_date, unit, quantity, hours, billable, description)
    VALUES (v_tenant, v_org, v_person, v_project, v_day, 'hours', v_hours, v_hours, true, 'QA T&M implementation') RETURNING id INTO v_entry;
    UPDATE app.timesheet_entries SET status = 'submitted', submitted_at = now() WHERE id = v_entry;
    UPDATE app.timesheet_entries SET status = 'line_manager_approved', line_manager_approved_at = now(), line_manager_approved_by = v_founder WHERE id = v_entry;
    UPDATE app.timesheet_entries SET status = 'approved', approved_at = now(), approved_by = v_manager,
      cost_rate_id = v_rate.id, cost_currency = v_rate.currency, frozen_cost_rate = v_rate.hourly_rate,
      computed_cost = round(v_hours * v_rate.hourly_rate, 2), frozen_billable_rate = v_rate.billable_hourly_rate,
      computed_billable_amount = round(v_hours * v_rate.billable_hourly_rate, 2) WHERE id = v_entry;
  END LOOP;
END
$c23$;

-- C04: an owned open NPR opportunity for the dashboard and CSV journey. Reapplying is harmless.
SELECT set_config('bos.actor_id', 'p7-qa-fixture-commercial', true);
INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, owner_user_id, stage, currency, value)
SELECT o.tenant_id, o.id, 'DEAL-QA-C04', 'QA dashboard export', c.id, u.id, 'qualified', 'NPR', 50000.00
FROM app.organizations o
JOIN app.customers c ON c.tenant_id = o.tenant_id
JOIN app.parties p ON p.tenant_id = c.tenant_id AND p.id = c.id AND p.code = 'CUST-DEV'
JOIN app.users u ON u.tenant_id = o.tenant_id AND lower(u.email) = 'founder@dev.bos.test'
WHERE o.legal_name = 'Techrida Pvt. Ltd.'
  AND NOT EXISTS (SELECT 1 FROM app.opportunities d WHERE d.organization_id = o.id AND d.number = 'DEAL-QA-C04');

COMMIT;
